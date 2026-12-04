import { errors } from '@adonisjs/auth'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import type {} from '@adonisjs/auth/initialize_auth_middleware'
import { E_UNAUTHORIZED_ACCESS } from '../errors.ts'
import { contextEnforcement } from '../integration/context_enforcement.ts'
import { resolveRuntime } from '../integration/runtime.ts'
import { isServiceAdmission } from '../mode_projection.ts'
import type { ResolvedContext } from '../types.ts'

type Authenticated<User> = {
  kind: 'authenticated'
  user: User
  context?: ResolvedContext
  /** The raw guard and the raw user it held at admission, on an effective route only. */
  admittedBy?: { raw: GuardContract<unknown>; actor: unknown }
}

type AuthenticationState<User> =
  | { kind: 'unattempted' }
  | { kind: 'pending'; promise: Promise<User> }
  | Authenticated<User>
  | { kind: 'rejected' }

/**
 * The raw user each request was admitted for. Admission is memoised per request, so every facade
 * of the request compares the raw guard against this user rather than the one it sees later.
 */
const admittedActors = new WeakMap<HttpContext, unknown>()

/** Whether the raw guard still holds the user the request was admitted for. */
function stillAdmitted(admittedBy: { raw: GuardContract<unknown>; actor: unknown }): boolean {
  return admittedBy.raw.isAuthenticated && admittedBy.raw.user === admittedBy.actor
}

/** Request-local native authentication shared by both effective guard transports. */
export class EffectiveGuardAuthentication<User> {
  #state: AuthenticationState<User> = { kind: 'unattempted' }

  #ctx: HttpContext
  #rawName: string
  #driverName: string
  #unauthorizedMessage: string

  constructor(ctx: HttpContext, rawName: string, driverName: string, unauthorizedMessage: string) {
    this.#ctx = ctx
    this.#rawName = rawName
    this.#driverName = driverName
    this.#unauthorizedMessage = unauthorizedMessage
  }

  get attempted(): boolean {
    return this.#state.kind !== 'unattempted'
  }

  /**
   * The authenticated outcome while it still holds. After a raw login or logout in the same
   * request, an effective outcome no longer describes the raw guard and reads as unauthenticated.
   */
  get authenticated(): Authenticated<User> | undefined {
    if (this.#state.kind !== 'authenticated') return undefined
    const { admittedBy } = this.#state
    return admittedBy && !stillAdmitted(admittedBy) ? undefined : this.#state
  }

  #unauthorized() {
    return new E_UNAUTHORIZED_ACCESS(this.#unauthorizedMessage, {
      guardDriverName: this.#driverName,
    })
  }

  getUserOrFail(): User {
    const authenticated = this.authenticated
    if (authenticated && authenticated.user !== undefined) return authenticated.user
    if (!this.attempted) throw new RuntimeException('No effective user is authenticated')
    throw this.#unauthorized()
  }

  authenticate(): Promise<User> {
    if (this.#state.kind === 'pending') return this.#state.promise
    const promise = this.#authenticate().then(
      (authenticated) => {
        this.#state = authenticated
        return authenticated.user
      },
      (cause: unknown) => {
        this.#state = { kind: 'rejected' }
        throw cause
      }
    )
    this.#state = { kind: 'pending', promise }
    return promise
  }

  async #authenticate(): Promise<Authenticated<User>> {
    const runtime = await resolveRuntime(this.#ctx)
    const selected = runtime.selectGuard(this.#ctx)
    if (selected.kind !== 'effective') {
      // Without a single named credential, each facade keeps its native transport.
      const rawName = selected.kind === 'raw' ? selected.raw : this.#rawName
      const raw = this.#ctx.auth.use(rawName as never) as GuardContract<User>
      return { kind: 'authenticated', user: await raw.authenticate() }
    }

    const admitted = await runtime.admit(this.#ctx)
    contextEnforcement.assertContextEnforced(this.#ctx, admitted.context)
    const raw = this.#ctx.auth.use(selected.raw as never) as GuardContract<User>
    // Admission describes the effective user for this request. A raw logout or a raw login as
    // someone else ends authentication; the request is never admitted again (I10).
    // Real admission has already authenticated the raw guard; a test fake of `admit` has not.
    if (!raw.isAuthenticated && !(await raw.check())) throw this.#unauthorized()
    // The service's admission carries the raw user it authenticated; compare against that, so a
    // raw login between admission and the first facade use is refused. A fake has only the raw user.
    if (!admittedActors.has(this.#ctx))
      admittedActors.set(this.#ctx, isServiceAdmission(admitted) ? admitted.actor.user : raw.user)
    const admittedBy = { raw, actor: admittedActors.get(this.#ctx) }
    if (!stillAdmitted(admittedBy)) throw this.#unauthorized()
    return {
      kind: 'authenticated',
      user: admitted.effective.user as User,
      context: admitted.context,
      admittedBy,
    }
  }

  async check(): Promise<boolean> {
    try {
      await this.authenticate()
      return true
    } catch (error) {
      if (error instanceof errors.E_UNAUTHORIZED_ACCESS) return false
      throw error
    }
  }
}
