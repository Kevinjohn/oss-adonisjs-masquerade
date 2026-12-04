import { E_MASQUERADE_INVALID_INPUT } from './errors.ts'
import { isPersistedReasonV1 } from './mode_limits.ts'

/** Whether a start must carry a reason; set by the `reason` configuration key. */
export type ReasonRequirement = 'optional' | 'required'

/** Normalize start input. It must meet the persisted v1 rules and may add stricter ones. */
export function normalizeReason(value: unknown): string {
  if (typeof value !== 'string') throw new E_MASQUERADE_INVALID_INPUT()
  const reason = value.trim().replace(/\r\n/g, '\n')
  if (!isPersistedReasonV1(reason)) throw new E_MASQUERADE_INVALID_INPUT()
  return reason
}

/** An optional reason that is absent, null or blank is stored as null; any other value is normalized. */
export function requireStartReason(value: unknown, requirement: ReasonRequirement): string | null {
  if (
    requirement === 'optional' &&
    (value === undefined || value === null || (typeof value === 'string' && !value.trim()))
  )
    return null
  return normalizeReason(value)
}
