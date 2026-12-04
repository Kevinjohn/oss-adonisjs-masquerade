import { isBoundedString } from './bounded_string.ts'
import type { OwnerKey } from './types.ts'

// The bounds a persisted v1 mode row meets. They are frozen: tightening start input must not
// make a stored row unreadable, because no path could then clear it.

/** The longest mode, in seconds. */
export const MAX_MODE_SECONDS = 3600
export const NAMESPACE_MAX_BYTES = 128
export const ACTOR_ID_MAX_BYTES = 255
export const INCARNATION_MAX_BYTES = 128
export const TARGET_ID_MAX_BYTES = 255
export const TARGET_INCARNATION_MAX_BYTES = 128

const namespacePattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/

/** Whether a value is a v1 authority namespace. */
export function isPersistedNamespaceV1(value: unknown): value is string {
  return isBoundedString(value, NAMESPACE_MAX_BYTES) && namespacePattern.test(value)
}

/** Whether every owner key component meets the v1 bounds. */
export function isPersistedOwnerV1(owner: OwnerKey): boolean {
  return (
    isPersistedNamespaceV1(owner.namespace) &&
    isBoundedString(owner.actorId, ACTOR_ID_MAX_BYTES) &&
    isBoundedString(owner.actorIncarnation, INCARNATION_MAX_BYTES)
  )
}

/** Whether a stored reason meets the v1 rules. A start may add stricter rules; rows may not. */
export function isPersistedReasonV1(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    // A lone surrogate would be stored as U+FFFD, a different value from the one validated.
    value.isWellFormed() &&
    // Only LF and TAB are permitted inside a reason.
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(value) &&
    // Bidirectional overrides, invisible separators and line/paragraph separators can make the
    // audit text read differently from what was stored.
    !/[\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u.test(value) &&
    [...value].length <= 500 &&
    Buffer.byteLength(value) <= 2000
  )
}
