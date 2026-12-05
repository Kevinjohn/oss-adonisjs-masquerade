import { symbols } from '@adonisjs/auth'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import { EffectiveGuardAuthentication } from './effective_guard_authentication.ts'
import type { ResolvedContext } from '../types.ts'

/**
 * A native session wrapper; the raw guard continues to own all credentials.
 *
 * Requires the Auth named middleware to be registered under the literal key `auth`. Under another
 * key, effective routes fall back to the raw actor, `masquerade:routes --verify` reports
 * `"outside effective guard"`, and raw `masqueradeEdge.share` still shows the stored mode.
 * @internal
 */
export class EffectiveSessionGuard<User> implements GuardContract<User> {
  [symbols.GUARD_KNOWN_EVENTS] = undefined
  readonly driverName: string
  #authentication: EffectiveGuardAuthentication<User>
  #raw: GuardContract<User>

  get user(): User | undefined {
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
  constructor(rawName: string, ctx: HttpContext, raw: GuardContract<User>) {
    this.#raw = raw
    if (raw.driverName !== 'session')
      throw new InvalidArgumentsException('Masquerade requires a native session guard')
    this.driverName = raw.driverName
    this.#authentication = new EffectiveGuardAuthentication(
      ctx,
      rawName,
      this.driverName,
      'Invalid or expired user session'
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
  getUserOrFail(): User {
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
  async authenticate(): Promise<User> {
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
  authenticateAsClient(user: User, ...args: unknown[]) {
    return this.#raw.authenticateAsClient(user, ...args)
  }
}
