import { E_MASQUERADE_INVALID_MODE_ROW } from './errors.ts'
import { isBoundedString } from './bounded_string.ts'
import {
  isPersistedOwnerV1,
  isPersistedReasonV1,
  MAX_MODE_SECONDS,
  TARGET_ID_MAX_BYTES,
  TARGET_INCARNATION_MAX_BYTES,
} from './mode_limits.ts'
import type { ModeRow, OwnerKey } from './types.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const hash = /^[0-9a-f]{64}$/
export function isValidInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
}
export function requireValidModeRow(row: ModeRow | null, owner: OwnerKey): ModeRow | null {
  if (row === null) return null
  if (
    !row ||
    row.namespace !== owner.namespace ||
    row.actorId !== owner.actorId ||
    row.actorIncarnation !== owner.actorIncarnation ||
    !isPersistedOwnerV1(row) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    typeof row.revisionNonce !== 'string' ||
    !/^[0-9a-f]{32}$/.test(row.revisionNonce) ||
    typeof row.lastTransitionId !== 'string' ||
    !uuid.test(row.lastTransitionId) ||
    !isValidInstant(row.updatedAt)
  )
    throw new E_MASQUERADE_INVALID_MODE_ROW()
  if (row.state === 'idle') {
    if (row.modeId !== null || row.access !== null) throw new E_MASQUERADE_INVALID_MODE_ROW()
    for (const value of [
      row.targetId,
      row.targetIncarnation,
      row.actorStampHash,
      row.targetStampHash,
      row.reason,
      row.startedAt,
      row.expiresAt,
    ])
      if (value !== null) throw new E_MASQUERADE_INVALID_MODE_ROW()
  } else if (row.state === 'active') {
    if (
      typeof row.modeId !== 'string' ||
      !uuid.test(row.modeId) ||
      (row.access !== 'view' && row.access !== 'edit') ||
      !isBoundedString(row.targetId, TARGET_ID_MAX_BYTES) ||
      !isBoundedString(row.targetIncarnation, TARGET_INCARNATION_MAX_BYTES) ||
      typeof row.actorStampHash !== 'string' ||
      !hash.test(row.actorStampHash) ||
      typeof row.targetStampHash !== 'string' ||
      !hash.test(row.targetStampHash) ||
      !isValidInstant(row.startedAt) ||
      !isValidInstant(row.expiresAt) ||
      row.expiresAt <= row.startedAt ||
      Date.parse(row.expiresAt) - Date.parse(row.startedAt) > MAX_MODE_SECONDS * 1000 ||
      (row.reason !== null && !isPersistedReasonV1(row.reason))
    )
      throw new E_MASQUERADE_INVALID_MODE_ROW()
  } else throw new E_MASQUERADE_INVALID_MODE_ROW()
  return row
}
