import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { MasqueradeFakes } from '../masquerade_fakes.ts'
import type { MasqueradeFake, MasqueradeOverrides } from '../types.ts'

/**
 * Install scoped method overrides on the application's masquerade service for a test.
 *
 * Available only in the test environment. Overrides apply across the booted `services/main` export, container resolutions, controllers and
 * middleware without mutating methods on the service instance. Restore the real service by calling
 * `fake.restore()` or binding the returned handle with `using`.
 *
 * @throws {RuntimeException} Outside the test environment, without `MasqueradeProvider`, when a
 *   fake is already active for the same application, or when `resolve` or `resolveView` is
 *   overridden without `admit`.
 *
 * @example
 * ```ts
 * import app from '@adonisjs/core/services/app'
 * import { fakeMasquerade } from '@kevinjohn/adonisjs-masquerade/testing'
 *
 * using fake = await fakeMasquerade(app, {
 *   status: async () => ({ isMasquerading: false, contextToken: 'fake-token' }),
 * })
 * ```
 */
export async function fakeMasquerade(
  app: ApplicationService,
  overrides: MasqueradeOverrides
): Promise<MasqueradeFake> {
  if (!app.container.hasBinding(MasqueradeFakes)) {
    throw new RuntimeException('Register the Masquerade provider before installing a test fake')
  }
  const fakes = await app.container.make(MasqueradeFakes)
  return fakes.install(overrides)
}
