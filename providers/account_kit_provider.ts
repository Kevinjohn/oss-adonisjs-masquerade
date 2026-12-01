import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { HttpContext, Router } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { E_MASQUERADE_UNAVAILABLE } from '../src/errors.ts'
import type { ApplicationService } from '@adonisjs/core/types'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'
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

/** Validates the Account Kit guard and registered routes after HTTP router startup. */
export default class AccountKitProvider {
  constructor(protected app: ApplicationService) {}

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
    if (router.commited) {
      await this.#verifyManagedRoutes(router)
      return
    }

    // Server boot commits routes after ready. Server middleware runs before route dispatch,
    // including for a matched route that omitted the blocker.
    const server = await this.app.container.make('server')
    let verification: Promise<void> | undefined
    const verify = () => (verification ??= this.#verifyManagedRoutes(router))
    server.use([
      async () => ({
        default: class VerifyAccountKitRoutesMiddleware {
          async handle(ctx: HttpContext, next: NextFn) {
            try {
              await verify()
            } catch {
              ctx.logger.error(
                { code: 'E_MASQUERADE_UNAVAILABLE', component: 'account_kit' },
                'Account Kit managed routes could not be verified'
              )
              throw new E_MASQUERADE_UNAVAILABLE()
            }
            return next()
          }
        },
      }),
    ])
  }

  async #verifyManagedRoutes(router: Router): Promise<void> {
    const domains = router.toJSON()
    const managedRoutes = await this.app.container.make('account_kit.managed_routes')
    assertManagedRouteRegistration(domains, managedRoutes.registration(router))
    const mounted = Object.values(domains)
      .flat()
      .some((route) => route.name?.startsWith('accountKit.'))
    if (!mounted) return
    if (!(await checkManagedBlockerCoverage(domains)))
      throw new InvalidArgumentsException('Account Kit blocker middleware is missing')
    accountKitBlockerStatus.recordAccountKitBlocker(this.app)
  }
}
