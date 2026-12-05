import { symbols } from '@adonisjs/auth'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import { EffectiveGuardAuthentication } from './effective_guard_authentication.ts'
import type { EffectiveAccessTokensUser, ResolvedContext } from '../types.ts'

/**
 * Wraps the native token guard with effective-user admission.
 *
 * Requires the Auth named middleware to be registered under the literal key `auth`. Under another
 * key, effective routes fall back to the raw actor, `masquerade:routes --verify` reports
 * `"outside effective guard"`, and raw `masqueradeEdge.share` still shows the stored mode.
 * @internal
 */
export class EffectiveAccessTokensGuard<RawUser> implements GuardContract<
  EffectiveAccessTokensUser<RawUser>
> {
  [symbols.GUARD_KNOWN_EVENTS] = undefined
  readonly driverName: string
  #authentication: EffectiveGuardAuthentication<EffectiveAccessTokensUser<RawUser>>
  #raw: GuardContract<RawUser>

  get user(): EffectiveAccessTokensUser<RawUser> | undefined {
    return this.#authentication.authenticated?.user
  }
  get isAuthenticated(): boolean {
    return this.#authentication.authenticated !== undefined
  }
  get authenticationAttempted(): boolean {
    return this.#authentication.attempted
  }
  /** The view-as context admitted by `authenticate()` when the route selected this effective guard; otherwise undefined. */
  get context(): ResolvedContext | undefined {
    return this.#authentication.authenticated?.context
  }
  constructor(ctx: HttpContext, raw: GuardContract<RawUser>, rawName: string) {
    this.#raw = raw
    if (raw.driverName !== 'access_tokens')
      throw new InvalidArgumentsException('Masquerade requires a native access_tokens guard')
    this.driverName = raw.driverName
    this.#authentication = new EffectiveGuardAuthentication(
      ctx,
      rawName,
      this.driverName,
      'Unauthorized access'
    )
  }
  /**
   * Get the effective user after the route authenticates.
   *
   * @example
   * ```ts
   * const customer = guard.getUserOrFail()
   * ```
   */
  getUserOrFail(): EffectiveAccessTokensUser<RawUser> {
    return this.#authentication.getUserOrFail()
  }
  /**
   * Authenticate the raw credential and resolve the effective user for this route.
   *
   * @example
   * ```ts
   * const customer = await guard.authenticate()
   * ```
   */
  async authenticate(): Promise<EffectiveAccessTokensUser<RawUser>> {
    return this.#authentication.authenticate()
  }
  /**
   * Check whether the request authenticates; operational failures reject.
   *
   * @example
   * ```ts
   * const signedIn = await guard.check()
   * ```
   */
  async check(): Promise<boolean> {
    return this.#authentication.check()
  }
  /**
   * Delegate test-client authentication to the native guard.
   *
   * @example
   * ```ts
   * const credential = await guard.authenticateAsClient(operator)
   * ```
   */
  authenticateAsClient(user: EffectiveAccessTokensUser<RawUser>, ...args: unknown[]) {
    return this.#raw.authenticateAsClient(user as RawUser, ...args)
  }
}
