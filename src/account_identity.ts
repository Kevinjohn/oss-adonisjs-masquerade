import { errors } from '@adonisjs/auth'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import type {} from '@adonisjs/auth/initialize_auth_middleware'
import {
  E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED,
  E_MASQUERADE_AUTHORITY_FAILED,
} from './errors.ts'
import { isBoundedString } from './bounded_string.ts'
import { ACTOR_ID_MAX_BYTES, INCARNATION_MAX_BYTES } from './mode_limits.ts'
import type { NativeAuthority } from './types.ts'

/** The string form of a provider identifier; anything else fails closed. */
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
 * The account identity Masquerade keys mode state by. Native and Account Kit authorities, and the
 * Account Kit blocker, all derive it here in one order: identifier type, identifier bound, then
 * incarnation, so an unusable identifier never reaches the host's incarnation callback.
 *
 * Account Kit's `inspectAccount` also answers a non-canonical alias of an existing ID as no
 * account. That refusal is intended and stays in the Account Kit authority.
 */
export function deriveAccountOwner<User>(
  identifier: unknown,
  user: User,
  incarnation: NativeAuthority<User>['incarnation']
): { id: string; incarnation: string } {
  const id = requireCanonicalId(identifier)
  const accountIncarnation = incarnation === 'id' ? id : incarnation(user)
  if (!isBoundedString(accountIncarnation, INCARNATION_MAX_BYTES))
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  return { id, incarnation: accountIncarnation }
}

/**
 * Authenticate the actor through the named raw guard. Auth's `E_UNAUTHORIZED_ACCESS` passes
 * through from guard lookup and authentication; any other failure, or a raw guard with another
 * driver, is `E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED`.
 */
export async function authenticateRawActor<User>(
  ctx: HttpContext,
  guard: string,
  driver: string
): Promise<User> {
  let raw: GuardContract<User>
  try {
    raw = ctx.auth.use(guard as never) as GuardContract<User>
  } catch (error) {
    if (error instanceof errors.E_UNAUTHORIZED_ACCESS) throw error
    throw new E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED()
  }
  if (raw.driverName !== driver) throw new E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED()
  try {
    return await raw.authenticate()
  } catch (error) {
    if (error instanceof errors.E_UNAUTHORIZED_ACCESS) throw error
    throw new E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED()
  }
}
