import { errors } from '@adonisjs/auth'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import type {} from '@adonisjs/auth/initialize_auth_middleware'
import { E_UNAUTHORIZED_ACCESS } from '../errors.ts'
import { contextEnforcement } from '../integration/context_enforcement.ts'
import { resolveRuntime } from '../integration/runtime.ts'
import type { ResolvedContext } from '../types.ts'

type Authenticated<User> = { kind: 'authenticated'; user: User; context?: ResolvedContext }

type AuthenticationState<User> =
  | { kind: 'unattempted' }
  | { kind: 'pending'; promise: Promise<User> }
  | Authenticated<User>
  | { kind: 'rejected' }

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

  get authenticated(): Authenticated<User> | undefined {
    return this.#state.kind === 'authenticated' ? this.#state : undefined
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
    // Admission describes the effective user for this request. A raw logout still ends authentication.
    if (!raw.isAuthenticated) throw this.#unauthorized()
    return {
      kind: 'authenticated',
      user: admitted.effective.user as User,
      context: admitted.context,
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
