import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { Router } from '@adonisjs/core/http'
import type { ApplicationService } from '@adonisjs/core/types'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'
import VerifyAccountKitRoutesMiddleware from '../src/account_kit/verify_routes_middleware.ts'
import type { AccountKitAdapter } from '../src/types.ts'
import { assertManagedRouteRegistration } from '../src/account_kit/route_validation.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'
import type {} from '@kevinjohn/adonisjs-account-kit/account_kit_provider'

async function checkManagedBlockerCoverage(
  domains: Record<string, { name?: string; middleware: { all(): Set<unknown> } }[]>
): Promise<boolean> {
  const managed = Object.values(domains)
    .flat()
    .filter((route) => route.name?.startsWith('accountKit.'))
  if (!managed.length) return false
  for (const route of managed) {
    let found = false
    for (const item of route.middleware.all()) {
      if (item === AccountKitBlocker) {
        found = true
        continue
      }
      if (!item || typeof item !== 'object' || !('reference' in item)) continue
      const reference = (item as { reference: unknown }).reference
      if (reference === AccountKitBlocker) {
        found = true
        continue
      }
      if (typeof reference !== 'function') continue
      // Native class constructors have an immutable prototype property. Ordinary and
      // async import factories remain callable without constructing middleware.
      if (Object.getOwnPropertyDescriptor(reference, 'prototype')?.writable === false) continue
      try {
        const loaded = await (reference as () => Promise<{ default?: unknown }>)()
        if (loaded?.default === AccountKitBlocker) found = true
      } catch {
        /* A class reference or an unrelated loader is not the blocker. */
      }
    }
    if (!found) return false
  }
  return true
}

/** A verification that found the routes wrong, with the bounded reason the gate logs. */
type ManagedRouteFailure = {
  reason: 'registration' | 'blocker_missing'
  error: InvalidArgumentsException
}

/** Validates the Account Kit guard and registered routes after HTTP router startup. */
export default class AccountKitProvider {
  #verification?: Promise<ManagedRouteFailure | undefined>

  constructor(protected app: ApplicationService) {}

  /**
   * Outside the console, install the request gate before the HTTP server boots: the server fixes
   * its middleware and commits the router before `ready()` runs.
   */
  async boot(): Promise<void> {
    if (this.app.getEnvironment() === 'console') return
    const router = await this.app.container.make('router')
    const server = await this.app.container.make('server')
    this.app.container.bindValue(
      VerifyAccountKitRoutesMiddleware,
      new VerifyAccountKitRoutesMiddleware(() => this.#verify(router))
    )
    server.use([() => import('../src/account_kit/verify_routes_middleware.js')])
  }

  /**
   * Check the managed guard against Account Kit and, once the router has committed, that every
   * mounted `accountKit.*` route carries the blocker.
   */
  async ready(): Promise<void> {
    const adapter = (await this.app.container.make(NativeAdapter)) as AccountKitAdapter<unknown>
    if (!adapter.kit || !adapter.managedGuard)
      throw new InvalidArgumentsException('Account Kit native adapter required')
    const kit = await adapter.kit()
    if (!kit.authentication?.assertGuard)
      throw new InvalidArgumentsException('Account Kit authentication service required')
    kit.authentication.assertGuard(adapter.managedGuard)
    const router = await this.app.container.make('router')
    if (this.app.getEnvironment() === 'console' && !router.commited) router.commit()
    // An uncommitted router is checked by the gate `boot()` installed, before the first dispatch.
    if (!router.commited) return
    const failure = await this.#verify(router)
    if (failure) throw failure.error
  }

  /** One verification per process: the gate and `ready()` share its result. */
  #verify(router: Router): Promise<ManagedRouteFailure | undefined> {
    return (this.#verification ??= this.#verifyManagedRoutes(router))
  }

  async #verifyManagedRoutes(router: Router): Promise<ManagedRouteFailure | undefined> {
    const domains = router.toJSON()
    const managedRoutes = await this.app.container.make('account_kit.managed_routes')
    const registration = managedRoutes.registration(router)
    try {
      assertManagedRouteRegistration(domains, registration)
    } catch (error) {
      return { reason: 'registration', error: error as InvalidArgumentsException }
    }
    const mounted = Object.values(domains)
      .flat()
      .some((route) => route.name?.startsWith('accountKit.'))
    if (!mounted) return
    if (!(await checkManagedBlockerCoverage(domains)))
      return {
        reason: 'blocker_missing',
        error: new InvalidArgumentsException('Account Kit blocker middleware is missing'),
      }
    accountKitBlockerStatus.recordAccountKitBlocker(this.app)
  }
}
