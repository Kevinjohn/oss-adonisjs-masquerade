import { MasqueradeCallbackRegistration } from '../src/callback_registration.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import type { Router } from '@adonisjs/core/http'
import type { ManagedRoutes, ManagedRoutesOptions } from '@kevinjohn/adonisjs-account-kit/http'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import AccountKitProvider from '../providers/account_kit_provider.ts'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'
import VerifyAccountKitRoutesMiddleware from '../src/account_kit/verify_routes_middleware.ts'
import { inspectRouteCoverage } from './helpers/route_coverage.ts'
import { errors } from '../index.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'

function canLoadKit(): boolean {
  if (process.env.ACCOUNT_KIT_SOURCE) return true
  try {
    import.meta.resolve('@kevinjohn/adonisjs-account-kit/account_kit_provider')
    return true
  } catch {
    return false
  }
}

if (process.env.ACCOUNT_KIT_SOURCE) {
  const entry = pathToFileURL(
    resolve(process.env.ACCOUNT_KIT_SOURCE, 'build/providers/account_kit_provider.js')
  ).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@kevinjohn/adonisjs-account-kit/account_kit_provider')
        return { url: entry, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}

function register(
  managedRoutes: ManagedRoutes,
  router: Router,
  name = 'web',
  strategy = 'session',
  group?: string
): void {
  const mount = () =>
    managedRoutes.register(router, {
      prefix: '/kit',
      kit: async () => ({}),
      guard: { strategy, name, forRequest: () => ({}), current: async () => ({}) },
      enabled: ['authentication', 'passwordReset'],
    } as unknown as ManagedRoutesOptions<unknown>)
  if (group) router.group(mount).prefix('/api').as(group)
  else mount()
}

async function fixture(
  options: {
    managedRoutes?: boolean
    blocker?: boolean
    inlineBlocker?: boolean
    name?: string
    strategy?: string
    identifier?: unknown
    environment?: string
    group?: string
    /** Bind `NativeAdapter` through the Masquerade provider and `MasqueradeCallbackRegistration`. */
    registered?: boolean
  } = {}
) {
  const app = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [
          () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'),
          ...(options.registered ? [() => import('../providers/masquerade_provider.js')] : []),
        ],
      },
    })
    .create(new URL('../', import.meta.url))
    .createApp('web')
  await app.init()
  await app.boot()
  const router = await app.container.make('router')
  if (options.blocker !== false)
    router.use([
      options.inlineBlocker
        ? async () => ({ default: AccountKitBlocker })
        : () => import('../src/account_kit/managed_blocker_middleware.ts'),
    ])
  const managedRoutes = await app.container.make('account_kit.managed_routes')
  if (options.managedRoutes !== false)
    register(managedRoutes, router, 'web', 'session', options.group)
  const adapter = {
    authority: {
      namespace: 'users',
      incarnation: (user: { generation: string }) => user.generation,
    },
    provider: {
      createUserForGuard: async (_user: unknown) => ({ getId: () => options.identifier ?? 42 }),
    },
    authenticateActor: async () => {
      throw new Error('ability absent')
    },
    managedGuard: { name: options.name ?? 'web', strategy: options.strategy ?? 'session' },
    kit: async () => ({
      authentication: {
        assertGuard(guard: { name: string; strategy: string }) {
          if (guard.name !== 'web' || guard.strategy !== 'session')
            throw new TypeError('wrong guard')
        },
      },
    }),
  }
  const registry = options.registered
    ? await app.container.make(MasqueradeCallbackRegistration)
    : undefined
  registry?.register(() => ({ native: adapter as never }))
  const providerApp = {
    container: {
      bindValue: app.container.bindValue.bind(app.container),
      make: async (key: unknown) => {
        if (key === 'router') return router
        if (key === 'server') return app.container.make('server')
        if (key === 'account_kit.managed_routes') return managedRoutes
        if (key === NativeAdapter)
          return options.registered ? app.container.make(NativeAdapter) : adapter
        throw new Error(`Unexpected container key: ${String(key)}`)
      },
    },
    getEnvironment: () => options.environment ?? 'web',
  } as unknown as ApplicationService
  return {
    app,
    router,
    managedRoutes,
    adapter,
    providerApp,
    provider: new AccountKitProvider(providerApp),
  }
}

/** Commit the router as HTTP server boot does before providers become ready. */
function readyAfterServerBoot(host: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  host.router.commit()
  return host.provider.ready()
}

async function block(
  host: Awaited<ReturnType<typeof fixture>>,
  name: string,
  options: {
    authenticated?: boolean
    active?: boolean
    failure?: 'guard' | 'store'
    missingUser?: boolean
  } = {}
) {
  const reads: unknown[] = []
  let nextCalls = 0
  const user = { generation: 'second' }
  const ctx = {
    route: { name },
    auth: {
      use: () => {
        if (options.failure === 'guard') throw new Error('guard unavailable')
        return {
          user: options.missingUser ? undefined : user,
          check: async () => options.authenticated ?? true,
        }
      },
    },
    containerResolver: {
      make: async (key: unknown) => {
        if (key === 'router') return host.router
        if (key === 'account_kit.managed_routes') return host.managedRoutes
        if (key === NativeAdapter) return host.adapter
        if (key === 'masquerade.runtime')
          return {
            activeMode: async (owner: unknown) => {
              reads.push(owner)
              if (options.failure === 'store') throw new Error('store unavailable')
              return options.active ?? false
            },
          }
        throw new Error(`unexpected ${key}`)
      },
    },
  } as unknown as HttpContext
  const call = () =>
    new AccountKitBlocker().handle(ctx, async () => {
      nextCalls++
      return 'next'
    })
  return { call, reads, nextCalls: () => nextCalls }
}

test.group('Account Kit provider', () => {
  test('requires the native adapter and authentication service before route validation', async ({
    assert,
  }) => {
    for (const missing of ['adapter', 'authentication'] as const) {
      const host = await fixture()
      try {
        if (missing === 'adapter') {
          delete (host.adapter as { kit?: unknown }).kit
        } else {
          host.adapter.kit = async () => ({ authentication: undefined }) as never
        }
        await assert.rejects(
          () => host.provider.ready(),
          missing === 'adapter'
            ? 'Account Kit native adapter required'
            : 'Account Kit authentication service required'
        )
      } finally {
        await host.app.terminate()
      }
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('a host without managed routes neither requires nor verifies a blocker', async ({
    assert,
  }) => {
    const host = await fixture({ managedRoutes: false, blocker: false })
    try {
      host.router.get('/health', () => 'ok').as('health')
      await readyAfterServerBoot(host)
      assert.isFalse(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('verifies registered routes and installed blocker at ready once the server commits', async ({
    assert,
  }) => {
    const host = await fixture()
    try {
      await readyAfterServerBoot(host)
      assert.isTrue(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('a masquerade.native bound from masquerade.callbacks passes the ready checks', async ({
    assert,
  }) => {
    const host = await fixture({ registered: true })
    try {
      await readyAfterServerBoot(host)
      assert.strictEqual(await host.app.container.make(NativeAdapter), host.adapter as never)
      assert.isTrue(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('leaves the router uncommitted and the blocker unverified outside the console', async ({
    assert,
  }) => {
    const host = await fixture({ environment: 'web' })
    try {
      await host.provider.ready()
      assert.isFalse(host.router.commited)
      assert.isFalse(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
      host.router.commit()
      await host.provider.ready()
      assert.isTrue(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('leaves route verification to masquerade:routes in the console', async ({ assert }) => {
    const host = await fixture({ environment: 'console', blocker: false })
    try {
      await host.provider.ready()
      assert.isFalse(host.router.commited)
      assert.isFalse(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('recognizes an inline lazy loader for the same blocker class', async ({ assert }) => {
    const host = await fixture({ inlineBlocker: true })
    try {
      await readyAfterServerBoot(host)
      assert.isTrue(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('does not invoke raw inline route middleware while verifying blocker installation', async ({
    assert,
  }) => {
    const host = await fixture()
    try {
      host.router.commit()
      let calls = 0
      const rawRequestMiddleware = async () => {
        calls++
      }
      for (const route of host.router.toJSON().root ?? []) {
        if (!route.name?.startsWith('accountKit.')) continue
        const original = route.middleware.all.bind(route.middleware)
        route.middleware.all = () => new Set([...original(), rawRequestMiddleware])
      }
      await host.provider.ready()
      assert.equal(calls, 0)
      assert.isTrue(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp))
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  for (const [label, values] of [
    ['name', { name: 'wrong' }],
    ['strategy', { strategy: 'access_tokens' }],
  ] as const)
    test(`rejects mismatched managed guard ${label}`, async ({ assert }) => {
      const host = await fixture(values)
      try {
        await assert.rejects(() => host.provider.ready(), 'wrong guard')
      } finally {
        await host.app.terminate()
      }
    }).skip(
      !canLoadKit() && !process.env.CI,
      'requires installed Account Kit or ACCOUNT_KIT_SOURCE'
    )

  test('rejects managed routes renamed by a route group', async ({ assert }) => {
    const host = await fixture({ group: 'api' })
    try {
      await assert.rejects(() => readyAfterServerBoot(host), /is not mounted/)
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('rejects a mounted managed route without the blocker', async ({ assert }) => {
    const host = await fixture({ blocker: false })
    try {
      await assert.rejects(
        () => readyAfterServerBoot(host),
        'Account Kit managed-route blocker (AccountKitBlocker) is missing'
      )
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('logs a bounded reason when the request gate finds the routes unverifiable', async ({
    assert,
  }) => {
    for (const reason of ['blocker_missing', 'registration', 'unexpected'] as const) {
      const host = await fixture({ environment: 'web', blocker: reason !== 'blocker_missing' })
      try {
        if (reason === 'registration')
          host.router.get('/rogue', async () => {}).as('accountKit.rogue')
        if (reason === 'unexpected') {
          const container = host.providerApp.container as { make(key: unknown): Promise<unknown> }
          const make = container.make
          container.make = async (key) => {
            if (key === 'account_kit.managed_routes') throw new Error('secret container detail')
            return make(key)
          }
        }
        await host.provider.boot()
        host.router.commit()
        const gate = await host.app.container.make(VerifyAccountKitRoutesMiddleware)
        const logs: unknown[] = []
        let nextCalls = 0
        const ctx = { logger: { error: (...entry: unknown[]) => logs.push(entry) } }
        await assert.rejects(
          () => gate.handle(ctx as never, async () => nextCalls++),
          errors.E_MASQUERADE_ACCOUNT_KIT_ROUTES,
          'Masquerade is unavailable'
        )
        assert.deepEqual(
          logs,
          [
            [
              { code: 'E_MASQUERADE_UNAVAILABLE', component: 'account_kit', reason },
              'Account Kit managed routes could not be verified',
            ],
          ],
          reason
        )
        assert.equal(nextCalls, 0)
      } finally {
        await host.app.terminate()
      }
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('rejects a mounted name absent from registration', async ({ assert }) => {
    const host = await fixture()
    try {
      host.router.get('/rogue', async () => {}).as('accountKit.rogue')
      await assert.rejects(
        () => readyAfterServerBoot(host),
        'Account Kit managed route accountKit.rogue is not registered'
      )
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  for (const field of ['method', 'path'] as const)
    test(`rejects a registered route with a changed ${field}`, async ({ assert }) => {
      const host = await fixture()
      // Account Kit freezes its registration, so serve a drifted copy instead of editing it.
      const registration = host.managedRoutes.registration(host.router)!
      const [first, ...rest] = registration.routes
      const drifted = {
        ...registration,
        routes: [{ ...first, [field]: field === 'method' ? 'DELETE' : '/wrong' }, ...rest],
      }
      host.managedRoutes.registration = () => drifted
      try {
        await assert.rejects(
          () => readyAfterServerBoot(host),
          'Account Kit managed route accountKit.auth.csrf is not registered'
        )
      } finally {
        Reflect.deleteProperty(host.managedRoutes, 'registration')
        await host.app.terminate()
      }
    }).skip(
      !canLoadKit() && !process.env.CI,
      'requires installed Account Kit or ACCOUNT_KIT_SOURCE'
    )

  test('blocks an active actor without requiring masquerade token ability', async ({ assert }) => {
    const host = await fixture()
    try {
      host.router.commit()
      const attempt = await block(host, 'accountKit.auth.passwordReset.request', { active: true })
      try {
        await attempt.call()
        assert.fail('expected active route to block')
      } catch (error) {
        assert.equal((error as { code: string }).code, 'E_MASQUERADE_ACTION_BLOCKED')
        assert.equal((error as { blockedBy: string }).blockedBy, 'sensitive')
        assert.equal((error as { status: number }).status, 403)
      }
      assert.deepEqual(attempt.reads, [
        { namespace: 'users', actorId: '42', actorIncarnation: 'second' },
      ])
      assert.equal(attempt.nextCalls(), 0)
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('reports the same managed routes and exemptions as the global blocker', async ({
    assert,
  }) => {
    const host = await fixture()
    try {
      host.router.get('/host/csrf', async () => {}).as('host.accountKit.auth.csrf')
      host.router.commit()
      const domains = host.router.toJSON()
      const report = () =>
        inspectRouteCoverage(
          domains,
          'web',
          'web',
          ['web'],
          {},
          accountKitBlockerStatus.hasVerifiedAccountKitBlocker(host.providerApp)
        )
      const unverified = await report()
      await host.provider.ready()
      const verified = await report()

      for (const [name, action, label] of [
        ['accountKit.auth.passwordReset.request', 'MUTATION', 'blocked while active'],
        ['accountKit.account.credential.revoke', 'MUTATION', 'exempt'],
        ['accountKit.auth.csrf', 'READ', 'exempt'],
        ['host.accountKit.auth.csrf', 'READ', undefined],
      ] as const) {
        const pattern = domains.root.find((entry) => entry.name === name)?.pattern
        assert.isString(pattern, `expected ${name} to be mounted`)
        const unclassified = `${pattern} [UNCLASSIFIED ${action}]`
        const unverifiedLabel = label
          ? `${unclassified} (managed-route blocker AccountKitBlocker missing or unverified)`
          : unclassified
        assert.include(`${unverified.join('\n')}\n`, `${unverifiedLabel}\n`, name)
        if (label) {
          const managed = verified.find((section) => section.startsWith('Account Kit managed\n'))
          assert.include(managed, `${pattern} [Account Kit managed (${label}) ${action}]`, name)
        } else {
          const unprotected = verified.find((section) => section.startsWith('unprotected\n'))
          assert.include(`${unprotected}\n`, `${unclassified}\n`, name)
        }

        const attempt = await block(host, name, { active: true })
        if (label === 'blocked while active') {
          await assert.rejects(
            attempt.call,
            errors.E_MASQUERADE_ACTION_BLOCKED,
            'Action is blocked while masquerading'
          )
          assert.lengthOf(attempt.reads, 1, name)
          assert.equal(attempt.nextCalls(), 0, name)
        } else {
          assert.equal(await attempt.call(), 'next', name)
          assert.lengthOf(attempt.reads, 0, name)
          assert.equal(attempt.nextCalls(), 1, name)
        }
      }
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('passes idle, expired, exempt, unrelated and unauthenticated requests without extra reads', async ({
    assert,
  }) => {
    const host = await fixture()
    try {
      host.router.commit()
      for (const [name, options, expectedReads] of [
        ['accountKit.auth.passwordReset.request', { active: false }, 1],
        ['accountKit.auth.passwordReset.request', { authenticated: false }, 0],
        ['accountKit.account.credential.revoke', { active: true }, 0],
        ['accountKit.auth.csrf', { active: true }, 0],
        ['business.route', { active: true }, 0],
      ] as const) {
        const attempt = await block(host, name, options)
        assert.equal(await attempt.call(), 'next')
        assert.equal(attempt.reads.length, expectedReads)
      }
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('maps raw guard and store failures to 503', async ({ assert }) => {
    const host = await fixture()
    try {
      host.router.commit()
      for (const failure of ['guard', 'store'] as const) {
        const attempt = await block(host, 'accountKit.auth.passwordReset.request', { failure })
        try {
          await attempt.call()
          assert.fail('expected unavailable route')
        } catch (error) {
          assert.equal((error as { code: string }).code, 'E_MASQUERADE_UNAVAILABLE')
          assert.equal((error as { status: number }).status, 503)
        }
      }
    } finally {
      await host.app.terminate()
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')

  test('rejects missing guard users and unsupported or oversized owner identifiers', async ({
    assert,
  }) => {
    for (const options of [
      { missingUser: true, identifier: 42 },
      { missingUser: false, identifier: { id: 42 } },
      { missingUser: false, identifier: 'x'.repeat(256) },
    ]) {
      const host = await fixture({ identifier: options.identifier })
      try {
        host.router.commit()
        let providerCalls = 0
        const createUserForGuard = host.adapter.provider.createUserForGuard
        host.adapter.provider.createUserForGuard = async (user) => {
          providerCalls++
          return createUserForGuard(user)
        }
        const attempt = await block(host, 'accountKit.auth.passwordReset.request', options)
        await assert.rejects(attempt.call, 'Masquerade is unavailable')
        assert.deepEqual(attempt.reads, [])
        assert.equal(attempt.nextCalls(), 0)
        if (options.missingUser) assert.equal(providerCalls, 0)
      } finally {
        await host.app.terminate()
      }
    }
  }).skip(!canLoadKit() && !process.env.CI, 'requires installed Account Kit or ACCOUNT_KIT_SOURCE')
})
