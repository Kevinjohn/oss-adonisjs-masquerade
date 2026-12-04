import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import VerifyAccountKitRoutesMiddleware from '../src/account_kit/verify_routes_middleware.ts'
import type { AccountKitAdapter } from '../src/types.ts'
import { verifyManagedRoutes } from '../src/account_kit/managed_route_verification.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'
import type {} from '@kevinjohn/adonisjs-account-kit/account_kit_provider'

/** Validates the Account Kit guard and registered routes after HTTP router startup. */
export default class AccountKitProvider {
  constructor(protected app: ApplicationService) {}

  /** Tell `masquerade:routes` to verify the Account Kit routes. */
  register(): void {
    accountKitBlockerStatus.recordAccountKitProvider(this.app)
  }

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
      new VerifyAccountKitRoutesMiddleware(() => verifyManagedRoutes(this.app, router))
    )
    server.use([() => import('../src/account_kit/verify_routes_middleware.js')])
  }

  /**
   * Check the managed guard against Account Kit and, once an HTTP router has committed, that every
   * mounted `accountKit.*` route carries the blocker. Ace commands leave the routes to
   * `masquerade:routes`, so a route problem does not stop `masquerade:stop`.
   */
  async ready(): Promise<void> {
    const adapter = (await this.app.container.make(NativeAdapter)) as AccountKitAdapter<unknown>
    if (!adapter.kit || !adapter.managedGuard)
      throw new InvalidArgumentsException('Account Kit native adapter required')
    const kit = await adapter.kit()
    if (!kit.authentication?.assertGuard)
      throw new InvalidArgumentsException('Account Kit authentication service required')
    kit.authentication.assertGuard(adapter.managedGuard)
    if (this.app.getEnvironment() === 'console') return
    const router = await this.app.container.make('router')
    // An uncommitted router is checked by the gate `boot()` installed, before the first dispatch.
    if (!router.commited) return
    const failure = await verifyManagedRoutes(this.app, router)
    if (failure) throw failure.error
  }
}
