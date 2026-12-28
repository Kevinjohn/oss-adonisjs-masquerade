import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  E_MASQUERADE_CLOCK_INVALID,
  E_MASQUERADE_INVALID_MODE_ROW,
  E_MASQUERADE_INVALID_TRANSITION,
  E_MASQUERADE_PRUNE_PROGRESS,
  E_MASQUERADE_STORE_UNAVAILABLE,
  E_MASQUERADE_UNKNOWN_COMMIT,
} from './errors.ts'
import { randomUUID } from 'node:crypto'
import { validateConfig } from './define_config.ts'
import { openControlStore } from './control_store.ts'
import { isStoreRefusal } from './control_store_lifetime.ts'
import type { ControlStoreOpener } from './control_store.ts'
import { requireActiveCandidate } from './active_modes.ts'
import { commitTransition, createIdleRowAfterTransition } from './mode_transition.ts'
import { requireValidModeRow } from './row_validation.ts'
import { MAX_PRUNE_BATCH_SIZE } from './store_batch_input.ts'
import type { ObserverDependencies } from './observers.ts'
import type {
  AuditOutcomeCode,
  MasqueradeConfig,
  ModeRow,
  PruneOptions,
  PruneResult,
  RequestControlStore,
  TransitionEvent,
} from './types.ts'

export const DEFAULT_PRUNE_BATCH_SIZE = 100
/** Event retention batches one pass may delete, the same bound as a bulk stop. */
export const MAX_RETENTION_BATCHES = 100
export { MAX_PRUNE_BATCH_SIZE } from './store_batch_input.ts'

export interface PruneDependencies extends ObserverDependencies {
  environment: string
  clock?: () => Date
  /** Reuses the runtime's opened store instead of opening another. */
  openStore?: ControlStoreOpener
}

export type PrunePhase =
  | 'event_retention'
  | 'expired_batch'
  | 'candidate'
  | 'read'
  | 'expiry_commit'
  | 'malformed_candidate'
  | 'malformed_row'
  | 'unadvanceable_row'

/** Phases that skip a row and finish the pass, so they say nothing about the store's health. */
const SKIPPED_ROW_PHASES: readonly string[] = [
  'malformed_candidate',
  'malformed_row',
  'unadvanceable_row',
] satisfies PrunePhase[]

/** Whether a pass stopped because a store operation failed or had an uncertain outcome. */
export function isPruneStoreFailure(error: unknown): boolean {
  return (
    error instanceof E_MASQUERADE_PRUNE_PROGRESS &&
    !SKIPPED_ROW_PHASES.includes(error.phase) &&
    !isStoreRefusal(error.cause)
  )
}

function resolveNow(options: PruneOptions, dependencies: PruneDependencies): Date {
  try {
    const value = options.now ?? (dependencies.clock ?? (() => new Date()))()
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw new E_MASQUERADE_CLOCK_INVALID()
    // Instants compare as text, which holds only for four-digit years.
    if (!/^\d{4}-/.test(value.toISOString())) throw new E_MASQUERADE_CLOCK_INVALID()
    return new Date(value.getTime())
  } catch {
    throw new E_MASQUERADE_CLOCK_INVALID()
  }
}

/**
 * Process one bounded housekeeping pass: event retention in up to `MAX_RETENTION_BATCHES`
 * batches, then one expiry batch, which is re-read and guarded by CAS per owner.
 * Retention applies to every namespace visible through this store; use a scoped store when
 * namespaces need different retention policies.
 */
export async function pruneMasquerade<User, Request>(
  config: MasqueradeConfig<User, Request, RequestControlStore>,
  dependencies: PruneDependencies,
  options: PruneOptions = {}
): Promise<PruneResult> {
  const batchSize = options.batchSize ?? DEFAULT_PRUNE_BATCH_SIZE
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_PRUNE_BATCH_SIZE)
    throw new InvalidArgumentsException(
      `Masquerade prune batch size must be an integer from 1 to ${MAX_PRUNE_BATCH_SIZE}`
    )

  const now = resolveNow(options, dependencies).toISOString()
  const validated = validateConfig(config)
  const required = ['read', 'compareAndSet', 'expiredBatch', 'pruneEvents'] as const
  const store = dependencies.openStore
    ? await dependencies.openStore(required)
    : await openControlStore(validated.store, dependencies.environment, required)

  // Event retention runs first, so a row that blocks expiry never blocks retention.
  let eventsDeleted = 0
  let retentionDrained = true
  let expired = 0
  let malformed:
    | { phase: 'malformed_candidate' | 'malformed_row' | 'unadvanceable_row'; cause: unknown }
    | undefined
  const throwPruneFailure = (
    phase: PrunePhase,
    failure?: { cause: unknown },
    indeterminate = false
  ): never => {
    const skippedPhase = malformed && malformed.phase !== phase ? malformed.phase : undefined
    throw new E_MASQUERADE_PRUNE_PROGRESS(
      phase,
      { expired, eventsDeleted },
      indeterminate,
      failure || skippedPhase
        ? { ...failure, ...(skippedPhase ? { skippedPhase } : {}) }
        : undefined
    )
  }
  if (validated.retention !== 'host-managed') {
    const before = new Date(Date.parse(now) - validated.retention.days * 86_400_000)
    if (!Number.isFinite(before.getTime())) throw new E_MASQUERADE_CLOCK_INVALID()
    try {
      // Drain in bounded batches, so retention keeps up with a ledger that grows faster than one
      // batch per pass.
      retentionDrained = false
      for (let batch = 0; batch < MAX_RETENTION_BATCHES && !retentionDrained; batch++) {
        const deleted = await store.pruneEvents({ before: before.toISOString(), limit: batchSize })
        if (!Number.isSafeInteger(deleted) || deleted < 0 || deleted > batchSize)
          throw new E_MASQUERADE_STORE_UNAVAILABLE()
        eventsDeleted += deleted
        retentionDrained = deleted < batchSize
      }
    } catch (error) {
      return throwPruneFailure('event_retention', { cause: error }, true)
    }
  }
  let candidates: ModeRow[]
  try {
    candidates = await store.expiredBatch({ now, limit: batchSize })
    if (!Array.isArray(candidates) || candidates.length > batchSize)
      throw new E_MASQUERADE_STORE_UNAVAILABLE()
  } catch (error) {
    return throwPruneFailure('expired_batch', { cause: error })
  }

  for (const candidate of candidates) {
    let candidateRow
    try {
      candidateRow = requireActiveCandidate(candidate)
    } catch (error) {
      malformed ??= { phase: 'malformed_candidate', cause: error }
      continue
    }
    const owner = {
      namespace: candidateRow.namespace,
      actorId: candidateRow.actorId,
      actorIncarnation: candidateRow.actorIncarnation,
    }
    let current: ModeRow | null
    try {
      current = requireValidModeRow(await store.read(owner), owner)
    } catch (error) {
      if (!(error instanceof E_MASQUERADE_INVALID_MODE_ROW))
        return throwPruneFailure('read', { cause: error })
      malformed ??= { phase: 'malformed_row', cause: error }
      continue
    }
    if (
      current?.state !== 'active' ||
      current.revision !== candidateRow.revision ||
      current.expiresAt !== candidateRow.expiresAt ||
      current.expiresAt > now
    )
      continue

    if (current.revision === Number.MAX_SAFE_INTEGER) {
      malformed ??= { phase: 'unadvanceable_row', cause: new E_MASQUERADE_INVALID_TRANSITION() }
      continue
    }
    if (current.updatedAt > now) {
      malformed ??= { phase: 'unadvanceable_row', cause: new E_MASQUERADE_CLOCK_INVALID() }
      continue
    }

    const id = randomUUID()
    const event: TransitionEvent = {
      ...owner,
      id,
      modeId: current.modeId,
      targetId: current.targetId,
      targetIncarnation: current.targetIncarnation,
      access: current.access,
      at: now,
      kind: 'expired',
      outcomeCode: 'expired' satisfies AuditOutcomeCode<'expired'>,
      revision: current.revision + 1,
    }
    let next
    try {
      next = createIdleRowAfterTransition(current, event)
    } catch (error) {
      return throwPruneFailure('expiry_commit', { cause: error })
    }
    try {
      const outcome = await commitTransition(store, dependencies, {
        owner,
        expected: current.revision,
        next,
        event,
      })
      if (outcome === 'conflict') continue
    } catch (error) {
      return throwPruneFailure(
        'expiry_commit',
        { cause: error },
        error instanceof E_MASQUERADE_UNKNOWN_COMMIT
      )
    }
    expired++
  }

  if (malformed) return throwPruneFailure(malformed.phase, { cause: malformed.cause })
  return { expired, eventsDeleted, retentionDrained }
}
