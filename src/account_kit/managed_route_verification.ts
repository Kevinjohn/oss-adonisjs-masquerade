import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { Router } from '@adonisjs/core/http'
import type { ApplicationService } from '@adonisjs/core/types'
import AccountKitBlocker from './managed_blocker_middleware.ts'
import { assertManagedRouteRegistration } from './route_validation.ts'
import { accountKitBlockerStatus } from '../integration/account_kit_status.ts'
import type {} from '@kevinjohn/adonisjs-account-kit/account_kit_provider'

/** A verification that found the routes wrong, with the bounded reason the gate logs. */
export type ManagedRouteFailure = {
  reason: 'registration' | 'blocker_missing'
  error: InvalidArgumentsException
}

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

const verifications = new WeakMap<ApplicationService, Promise<ManagedRouteFailure | undefined>>()

/**
 * Check a committed router's `accountKit.*` routes against Account Kit's registration and the
 * blocker. One check per application: the request gate, the provider and `masquerade:routes`
 * share its result.
 */
export function verifyManagedRoutes(
  app: ApplicationService,
  router: Router
): Promise<ManagedRouteFailure | undefined> {
  let verification = verifications.get(app)
  if (!verification) {
    verification = runVerification(app, router)
    verifications.set(app, verification)
  }
  return verification
}

async function runVerification(
  app: ApplicationService,
  router: Router
): Promise<ManagedRouteFailure | undefined> {
  const domains = router.toJSON()
  const managedRoutes = await app.container.make('account_kit.managed_routes')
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
      error: new InvalidArgumentsException(
        'Account Kit managed-route blocker (AccountKitBlocker) is missing'
      ),
    }
  accountKitBlockerStatus.recordAccountKitBlocker(app)
}
