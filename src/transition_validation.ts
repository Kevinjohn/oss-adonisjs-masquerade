import { createHash } from 'node:crypto'
import { E_MASQUERADE_INVALID_TRANSITION } from './errors.ts'
import type { ActiveModeRow, CompareAndSetInput, ModeRow } from './types.ts'

/** Validate the CAS and return the storage-only fingerprint for an idle row. */
export function validateTransition(
  input: CompareAndSetInput,
  current: ModeRow | null,
  endedModeFingerprint: unknown
): string | null {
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
    throw new E_MASQUERADE_INVALID_TRANSITION()

  let mode: ActiveModeRow
  switch (event.kind) {
    case 'started':
      if (
        current?.state === 'active' ||
        next.state !== 'active' ||
        (current?.state === 'idle' &&
          (typeof endedModeFingerprint !== 'string' ||
            !/^[0-9a-f]{64}$/.test(endedModeFingerprint) ||
            fingerprintModeId(next.modeId) === endedModeFingerprint)) ||
        (event.reason ?? null) !== next.reason
      )
        throw new E_MASQUERADE_INVALID_TRANSITION()
      mode = next
      break
    case 'stopped':
    case 'expired':
    case 'invalidated':
      if (current?.state !== 'active' || next.state !== 'idle' || event.reason !== undefined)
        throw new E_MASQUERADE_INVALID_TRANSITION()
      mode = current
      break
    default:
      throw new E_MASQUERADE_INVALID_TRANSITION()
  }

  if (
    event.modeId !== mode.modeId ||
    event.access !== mode.access ||
    event.targetId !== mode.targetId ||
    event.targetIncarnation !== mode.targetIncarnation
  )
    throw new E_MASQUERADE_INVALID_TRANSITION()
  return next.state === 'idle' ? fingerprintModeId(mode.modeId) : null
}

/** The storage-only fingerprint of an ended mode ID, kept on its idle row. */
export function fingerprintModeId(modeId: string): string {
  return createHash('sha256').update(modeId).digest('hex')
}
