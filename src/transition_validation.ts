import { E_MASQUERADE_UNAVAILABLE } from './errors.ts'
import type { ActiveModeRow, CompareAndSetInput, ModeRow } from './types.ts'

/** Checks that the audit record describes a legal state change carried by the CAS. */
export function assertValidTransition(
  input: CompareAndSetInput,
  current: ModeRow | null,
  endedModeId?: unknown
): void {
  const { owner, next, event } = input
  if (
    next.namespace !== owner.namespace ||
    next.actorId !== owner.actorId ||
    next.actorIncarnation !== owner.actorIncarnation ||
    event.namespace !== owner.namespace ||
    event.actorId !== owner.actorId ||
    event.actorIncarnation !== owner.actorIncarnation ||
    event.revision !== next.revision ||
    event.id !== next.lastTransitionId ||
    event.at !== next.updatedAt ||
    (current?.revision ?? null) !== input.expected ||
    next.revision !== (input.expected ?? 0) + 1 ||
    (current &&
      (next.updatedAt < current.updatedAt || next.revisionNonce === current.revisionNonce))
  )
    throw new E_MASQUERADE_UNAVAILABLE()

  let mode: ActiveModeRow
  switch (event.kind) {
    case 'started':
      if (
        current?.state === 'active' ||
        next.state !== 'active' ||
        next.modeId === endedModeId ||
        (event.reason ?? null) !== next.reason
      )
        throw new E_MASQUERADE_UNAVAILABLE()
      mode = next
      break
    case 'stopped':
    case 'expired':
    case 'invalidated':
      if (current?.state !== 'active' || next.state !== 'idle' || event.reason !== undefined)
        throw new E_MASQUERADE_UNAVAILABLE()
      mode = current
      break
    default:
      throw new E_MASQUERADE_UNAVAILABLE()
  }

  if (
    event.modeId !== mode.modeId ||
    event.access !== mode.access ||
    event.targetId !== mode.targetId ||
    event.targetIncarnation !== mode.targetIncarnation
  )
    throw new E_MASQUERADE_UNAVAILABLE()
}
