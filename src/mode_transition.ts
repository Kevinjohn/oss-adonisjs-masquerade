import {
  E_MASQUERADE_INVALID_TRANSITION,
  E_MASQUERADE_STORE_UNAVAILABLE,
  E_MASQUERADE_UNKNOWN_COMMIT,
} from './errors.ts'
import { randomBytes } from 'node:crypto'
import { observe, reportUnknown } from './observers.ts'
import type { ObserverDependencies } from './observers.ts'
import type {
  ActiveModeRow,
  AuditEvent,
  CompareAndSetInput,
  RequestControlStore,
  IdleModeRow,
  ModeRow,
} from './types.ts'

export function advanceRevision(row: ModeRow | null): number {
  if (row?.revision === Number.MAX_SAFE_INTEGER) throw new E_MASQUERADE_INVALID_TRANSITION()
  return (row?.revision ?? 0) + 1
}

export function createIdleRowAfterTransition(row: ActiveModeRow, event: AuditEvent): IdleModeRow {
  return {
    namespace: row.namespace,
    actorId: row.actorId,
    actorIncarnation: row.actorIncarnation,
    state: 'idle',
    access: null,
    revision: advanceRevision(row),
    revisionNonce: randomBytes(16).toString('hex'),
    modeId: null,
    lastTransitionId: event.id,
    updatedAt: event.at,
    targetId: null,
    targetIncarnation: null,
    actorStampHash: null,
    targetStampHash: null,
    reason: null,
    startedAt: null,
    expiresAt: null,
  }
}

/** Apply one audited transition; callers decide what a conflict means. */
export async function commitTransition(
  store: RequestControlStore,
  dependencies: ObserverDependencies,
  input: CompareAndSetInput
): Promise<'applied' | 'conflict'> {
  let outcome
  try {
    outcome = await store.compareAndSet(input)
  } catch (error) {
    // The bundled stores validate the transition first; that refusal keeps its own class.
    if (error instanceof E_MASQUERADE_INVALID_TRANSITION) throw error
    throw new E_MASQUERADE_STORE_UNAVAILABLE()
  }
  if (outcome?.status === 'conflict') return 'conflict'
  if (outcome?.status !== 'applied' || outcome.transitionId !== input.event.id) {
    reportUnknown(dependencies, input.event.id)
    throw new E_MASQUERADE_UNKNOWN_COMMIT()
  }
  observe(dependencies, input.event)
  return 'applied'
}
