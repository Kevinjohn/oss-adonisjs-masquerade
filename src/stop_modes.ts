import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  E_MASQUERADE_AUTHORITY_FAILED,
  E_MASQUERADE_CLOCK_INVALID,
  E_MASQUERADE_INVALID_INPUT,
  E_MASQUERADE_STOP_CONFLICT,
  E_MASQUERADE_STOP_PROGRESS,
  E_MASQUERADE_STORE_UNAVAILABLE,
  E_MASQUERADE_UNKNOWN_ACTOR_ACCOUNT,
  E_MASQUERADE_UNKNOWN_COMMIT,
} from './errors.ts'
import { randomUUID } from 'node:crypto'
import { isBoundedString } from './bounded_string.ts'
import {
  commitTransition,
  createIdleRowAfterTransition,
  isClockBehindRow,
  requireClockPastRow,
} from './mode_transition.ts'
import { requireValidModeRow } from './row_validation.ts'
import { requireActiveCandidate, openOperatorStore } from './active_modes.ts'
import type { ControlStoreOpener } from './control_store.ts'
import type { ObserverDependencies } from './observers.ts'
import type {
  ActiveBatchOptions,
  AuditOutcomeCode,
  ActiveModeRow,
  RequestControlStore,
  MasqueradeConfig,
  ModeRow,
  NativeAuthority,
  OwnerKey,
  TransitionEvent,
} from './types.ts'
import { ACTOR_ID_MAX_BYTES, INCARNATION_MAX_BYTES, isPersistedNamespaceV1 } from './mode_limits.ts'

/** Outcome code of an invalidation requested through `masquerade:stop`. */
export const OPERATOR_STOP_OUTCOME = 'operator_stopped' satisfies AuditOutcomeCode<'invalidated'>

type AuditOutcomeFields<Kind extends TransitionEvent['kind']> = {
  kind: Kind
  outcomeCode: AuditOutcomeCode<Kind>
}

export const DEFAULT_STOP_BATCH_SIZE = 100
const CONFLICT_RETRIES = 3
export const MAX_STOP_BATCHES = 100

export interface StopModesDependencies extends ObserverDependencies {
  environment: string
  clock?: () => Date
  onSkipped?: ActiveBatchOptions['onSkipped']
  /** Reuses the runtime's opened store instead of opening another. */
  openStore?: ControlStoreOpener
}

export type StopModesSelection =
  | { actorId: string; actorIncarnation?: string; namespace?: string }
  | { all: true; batchSize?: number }

type StopCounts = { stopped: number; expired: number }
export type StopModesResult = StopCounts &
  ({ drained?: never } | { drained: true } | { drained: false; reason: 'stalled' | 'batch_limit' })

export type StopPhase = 'active_batch' | 'candidate' | 'read' | 'stop_commit'

function readCurrentTimestamp(dependencies: StopModesDependencies): string {
  try {
    const value = (dependencies.clock ?? (() => new Date()))()
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw new E_MASQUERADE_CLOCK_INVALID()
    const instant = value.toISOString()
    // Instants compare as text, which holds only for four-digit years.
    if (!/^\d{4}-/.test(instant)) throw new E_MASQUERADE_CLOCK_INVALID()
    return instant
  } catch {
    throw new E_MASQUERADE_CLOCK_INVALID()
  }
}

/**
 * Clear one active snapshot through CAS; a conflict means another transition won. A mode already
 * past its deadline is recorded as `expired`, as admission and prune record it.
 */
async function invalidate(
  store: RequestControlStore,
  dependencies: StopModesDependencies,
  current: ActiveModeRow,
  at: string
): Promise<'applied' | 'expired' | 'conflict'> {
  const lapsed = at >= current.expiresAt
  const owner: OwnerKey = {
    namespace: current.namespace,
    actorId: current.actorId,
    actorIncarnation: current.actorIncarnation,
  }
  const event: TransitionEvent = {
    ...owner,
    id: randomUUID(),
    modeId: current.modeId,
    targetId: current.targetId,
    targetIncarnation: current.targetIncarnation,
    access: current.access,
    at,
    ...(lapsed
      ? ({ kind: 'expired', outcomeCode: 'expired' } satisfies AuditOutcomeFields<'expired'>)
      : ({
          kind: 'invalidated',
          outcomeCode: OPERATOR_STOP_OUTCOME,
        } satisfies AuditOutcomeFields<'invalidated'>)),
    revision: current.revision + 1,
  }
  const outcome = await commitTransition(store, dependencies, {
    owner,
    expected: current.revision,
    next: createIdleRowAfterTransition(current, event),
    event,
  })
  return outcome === 'applied' && lapsed ? 'expired' : outcome
}

async function read(store: RequestControlStore, owner: OwnerKey): Promise<ModeRow | null> {
  try {
    return requireValidModeRow(await store.read(owner), owner)
  } catch (error) {
    throw new E_MASQUERADE_STORE_UNAVAILABLE({ cause: error })
  }
}

async function resolveIncarnation<User, Request>(
  config: MasqueradeConfig<User, Request, RequestControlStore> & {
    authority: NativeAuthority<User>
  },
  actorId: string,
  actorIncarnation: string | undefined
): Promise<string> {
  if (actorIncarnation !== undefined) return actorIncarnation
  if (config.authority.incarnation === 'id') return actorId
  let snapshot
  try {
    snapshot = await config.authority.inspectAccount(actorId)
  } catch (error) {
    throw new E_MASQUERADE_AUTHORITY_FAILED({ cause: error })
  }
  // A deleted or reused account has no current incarnation; the operator names the row's.
  if (!snapshot || snapshot.subject.id !== actorId) throw new E_MASQUERADE_UNKNOWN_ACTOR_ACCOUNT()
  return snapshot.subject.incarnation
}

/**
 * End active modes from the server without reading security stamps. Each stop re-reads the row,
 * commits an `invalidated` event through CAS and leaves the operator's next request idle.
 */
export async function stopActiveModes<User, Request>(
  config: MasqueradeConfig<User, Request, RequestControlStore> & {
    authority: NativeAuthority<User>
  },
  dependencies: StopModesDependencies,
  selection: StopModesSelection
): Promise<StopModesResult> {
  const store = await openOperatorStore(config, dependencies, [
    'read',
    'compareAndSet',
    'activeBatch',
  ])
  if ('actorId' in selection) {
    const namespace = selection.namespace ?? config.authority.namespace
    if (!isPersistedNamespaceV1(namespace)) throw new E_MASQUERADE_INVALID_INPUT()
    if (namespace !== config.authority.namespace && selection.actorIncarnation === undefined)
      throw new E_MASQUERADE_INVALID_INPUT()
    // Bound the operator's input before it reaches the host authority.
    if (!isBoundedString(selection.actorId, ACTOR_ID_MAX_BYTES))
      throw new E_MASQUERADE_INVALID_INPUT()
    const actorIncarnation = await resolveIncarnation(
      config,
      selection.actorId,
      selection.actorIncarnation
    )
    if (!isBoundedString(actorIncarnation, INCARNATION_MAX_BYTES))
      throw new E_MASQUERADE_INVALID_INPUT()
    const owner = {
      namespace,
      actorId: selection.actorId,
      actorIncarnation,
    }
    for (let attempt = 0; attempt < CONFLICT_RETRIES; attempt++) {
      const current = await read(store, owner)
      if (current?.state !== 'active') return { stopped: 0, expired: 0 }
      const at = readCurrentTimestamp(dependencies)
      requireClockPastRow(dependencies, current, at)
      let outcome
      try {
        outcome = await invalidate(store, dependencies, current, at)
      } catch (error) {
        if (error instanceof E_MASQUERADE_UNKNOWN_COMMIT)
          throw new E_MASQUERADE_STOP_PROGRESS('stop_commit', 0, error)
        throw error
      }
      if (outcome !== 'conflict')
        return { stopped: Number(outcome === 'applied'), expired: Number(outcome === 'expired') }
    }
    throw new E_MASQUERADE_STOP_CONFLICT()
  }

  const batchSize = selection.batchSize ?? DEFAULT_STOP_BATCH_SIZE
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)
    throw new InvalidArgumentsException(
      'Masquerade stop batch size must be an integer from 1 to 1000'
    )
  let stopped = 0
  let expired = 0
  for (let batch = 0; batch < MAX_STOP_BATCHES; batch++) {
    let candidates: ModeRow[]
    try {
      candidates = await store.activeBatch({ limit: batchSize, onSkipped: dependencies.onSkipped })
      if (!Array.isArray(candidates) || candidates.length > batchSize)
        throw new E_MASQUERADE_STORE_UNAVAILABLE()
    } catch (error) {
      throw new E_MASQUERADE_STOP_PROGRESS('active_batch', stopped, error, expired)
    }
    if (candidates.length === 0) return { stopped, expired, drained: true }
    let progressed = false
    for (const candidate of candidates) {
      let row: ActiveModeRow
      try {
        row = requireActiveCandidate(candidate)
      } catch (error) {
        throw new E_MASQUERADE_STOP_PROGRESS('candidate', stopped, error, expired)
      }
      let current: ModeRow | null
      try {
        current = requireValidModeRow(await store.read(row), row)
      } catch (error) {
        throw new E_MASQUERADE_STOP_PROGRESS('read', stopped, error, expired)
      }
      if (current?.state !== 'active' || current.revision !== row.revision) {
        progressed ||= candidateMoved(row, current)
        continue
      }
      let outcome
      try {
        const at = readCurrentTimestamp(dependencies)
        // A row written by a node whose clock runs ahead stays for a later pass, as a stall.
        if (isClockBehindRow(dependencies, current, at)) continue
        outcome = await invalidate(store, dependencies, current, at)
      } catch (error) {
        throw new E_MASQUERADE_STOP_PROGRESS('stop_commit', stopped, error, expired)
      }
      if (outcome === 'applied') stopped++
      if (outcome === 'expired') expired++
      if (outcome !== 'conflict') {
        progressed = true
      } else if (!progressed) {
        try {
          progressed = candidateMoved(row, await read(store, row))
        } catch (error) {
          throw new E_MASQUERADE_STOP_PROGRESS('read', stopped, error, expired)
        }
      }
    }
    if (!progressed) return { stopped, expired, drained: false, reason: 'stalled' }
  }
  return { stopped, expired, drained: false, reason: 'batch_limit' }
}

function candidateMoved(snapshot: ActiveModeRow, current: ModeRow | null): boolean {
  return current?.state !== 'active' || current.revision > snapshot.revision
}
