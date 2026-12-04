import { E_MASQUERADE_AUTHORITY_FAILED } from '../errors.ts'
import type { NativeAuthority } from '../types.ts'
import { isBoundedString } from '../bounded_string.ts'
import { ACTOR_ID_MAX_BYTES, INCARNATION_MAX_BYTES } from '../mode_limits.ts'

/** The string form of an Account Kit identifier; anything else fails closed. */
export function requireCanonicalId(value: unknown): string {
  if (
    typeof value !== 'string' &&
    typeof value !== 'bigint' &&
    !(typeof value === 'number' && Number.isSafeInteger(value))
  )
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  const id = String(value)
  if (!isBoundedString(id, ACTOR_ID_MAX_BYTES)) throw new E_MASQUERADE_AUTHORITY_FAILED()
  return id
}

/**
 * The account identity Masquerade keys mode state by. Admission and the Account Kit blocker both
 * derive it here, so they always name the same owner row.
 */
export function resolveAccountOwner<User>(
  incarnation: NativeAuthority<User>['incarnation'],
  user: User,
  identifier: unknown
): { id: string; incarnation: string } {
  const id = requireCanonicalId(identifier)
  const accountIncarnation = incarnation === 'id' ? id : incarnation(user)
  if (!isBoundedString(accountIncarnation, INCARNATION_MAX_BYTES))
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  return { id, incarnation: accountIncarnation }
}
