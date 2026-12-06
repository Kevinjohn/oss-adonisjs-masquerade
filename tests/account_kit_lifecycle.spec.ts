import { fixture } from './helpers/core.ts'
import { defineConfig } from '../src/define_config.ts'
import { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ApplicationService } from '@adonisjs/core/types'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { ExceptionHandler } from '@adonisjs/core/http'
import type { HttpContext, Router } from '@adonisjs/core/http'
import type { ManagedRoutes, ManagedRoutesOptions } from '@kevinjohn/adonisjs-account-kit/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { test } from '@japa/runner'
import AccountKitProvider from '../providers/account_kit_provider.ts'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'

type ReadyObservation = {
  environment: string
  committedAtEntry: boolean
  committed: boolean
  managedRoutes: string[]
  registeredRouteCountAtReady?: number
}

function loadAccountKitProvider() {
  const source = process.env.ACCOUNT_KIT_SOURCE
  const entry = source
    ? pathToFileURL(resolve(source, 'build/providers/account_kit_provider.js')).href
    : '@kevinjohn/adonisjs-account-kit/account_kit_provider'
  return import(entry)
}

/** The core app provider writes `.adonisjs/server` under the app root on ready. */
async function temporaryRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'masquerade-account-kit-'))
}

function canResolveAccountKitProvider(): boolean {
  if (process.env.ACCOUNT_KIT_SOURCE) return true
  try {
    import.meta.resolve('@kevinjohn/adonisjs-account-kit/account_kit_provider')
    return true
  } catch {
    return false
  }
}

async function dispatch(
  server: { handle(req: IncomingMessage, res: ServerResponse): unknown },
  url: string,
  method = 'GET'
) {
  const request = new IncomingMessage(new Socket())
  request.url = url
  request.method = method
  request.headers.host = 'localhost'
  const response = new ServerResponse(request)
  let body = ''
  response.end = ((chunk?: string | Buffer) => {
    if (chunk) body += chunk.toString()
    return response
  }) as ServerResponse['end']

  await server.handle(request, response)
  return { status: response.statusCode, body }
}

function readyProbe(
  observations: ReadyObservation[],
  commitRoutes = false,
  registeredRouteCount?: (router: Router) => number
) {
  return class ReadyProbeProvider {
    #app: ApplicationService
    constructor(app: ApplicationService) {
      this.#app = app
    }

    async ready(): Promise<void> {
      const router = await this.#app.container.make('router')
      const committedAtEntry = router.commited
      if (commitRoutes) router.commit()
      observations.push({
        environment: this.#app.getEnvironment(),
        committedAtEntry,
        committed: router.commited,
        managedRoutes: (router.toJSON().root ?? [])
          .filter((route) => route.name?.startsWith('accountKit.'))
          .map((route) => route.name!),
        ...(registeredRouteCount
          ? { registeredRouteCountAtReady: registeredRouteCount(router) }
          : {}),
      })
    }
  }
}

function registrationOptions(): ManagedRoutesOptions<unknown> {
  return {
    prefix: '/kit',
    kit: async () => ({}),
    guard: {
      strategy: 'session',
      name: 'web',
      forRequest: () => ({}),
      current: async () => ({}),
    },
    enabled: ['passwordReset'],
  } as unknown as ManagedRoutesOptions<unknown>
}

async function hasBlockerOnEveryManagedRoute(router: Router, expected: unknown): Promise<boolean> {
  const managed = (router.toJSON().root ?? []).filter((route) =>
    route.name?.startsWith('accountKit.')
  )
  if (managed.length === 0) return false
  for (const route of managed) {
    let found = false
    for (const item of route.middleware.all()) {
      const reference = (item as { reference?: unknown }).reference ?? item
      if (reference === expected) {
        found = true
        continue
      }
      if (typeof reference !== 'function') continue
      try {
        const loaded = await (reference as () => Promise<{ default?: unknown }>)()
        if (loaded?.default === expected) found = true
      } catch {
        // Unrelated lazy middleware does not establish blocker coverage.
      }
    }
    if (!found) return false
  }
  return true
}

test.group('Account Kit integration lifecycle', () => {
  test('router middleware after initialize_auth intercepts registered public managed routes', async ({
    assert,
  }) => {
    const events: string[] = []
    const root = await temporaryRoot()
    let managedRoutes: ManagedRoutes

    class BlockManagedRoutesMiddleware {
      async handle(ctx: HttpContext, next: NextFn): Promise<unknown> {
        events.push(`blocker:${ctx.route?.name}:${Boolean(ctx.auth)}`)
        if (ctx.route?.name?.startsWith('accountKit.'))
          return ctx.response.status(403).send('blocked')
        return next()
      }
    }

    const initializeAuthImport = () => import('@adonisjs/auth/initialize_auth_middleware')
    const blockerImport = async () => ({ default: BlockManagedRoutesMiddleware })
    const readyObservations: ReadyObservation[] = []
    const readyProvider = readyProbe(
      readyObservations,
      false,
      (router) => managedRoutes.registration(router)?.routes.length ?? 0
    )
    const app = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [
            () => import('./helpers/auth_manager_provider.js'),
            loadAccountKitProvider,
            async () => ({ default: readyProvider }),
          ],
        },
      })
      .create(pathToFileURL(root + '/'))
      .createApp('web')

    try {
      await app.init()
      await app.boot()
      const router = await app.container.make('router')
      router.use([initializeAuthImport, blockerImport])
      managedRoutes = await app.container.make('account_kit.managed_routes')
      managedRoutes.register(router, registrationOptions())
      const registrationBeforeStart = managedRoutes.registration(router)
      assert.exists(registrationBeforeStart, 'registration should be available immediately')
      assert.isAbove(registrationBeforeStart!.routes.length, 0)

      await app.start(async () => {
        const server = await app.container.make('server')
        await server.boot()
      })

      const registered = managedRoutes.registration(router)
      assert.exists(registered)
      assert.isAbove(registered!.routes.length, 0)
      assert.deepEqual(readyObservations, [
        {
          environment: 'web',
          committedAtEntry: true,
          committed: true,
          managedRoutes: (router.toJSON().root ?? [])
            .filter((route) => route.name?.startsWith('accountKit.'))
            .map((route) => route.name!),
          registeredRouteCountAtReady: registered!.routes.length,
        },
      ])
      const accountRoutes = (router.toJSON().root ?? []).filter((route) =>
        route.name?.startsWith('accountKit.')
      )
      assert.lengthOf(accountRoutes, registered!.routes.length)

      for (const route of accountRoutes) {
        const middleware = [...route.middleware.all()] as unknown as Array<{
          reference?: unknown
        }>
        const initializeAuthIndex = middleware.findIndex(
          (entry) =>
            typeof entry === 'object' &&
            'reference' in entry &&
            entry.reference === initializeAuthImport
        )
        const blockerIndex = middleware.findIndex(
          (entry) =>
            typeof entry === 'object' && 'reference' in entry && entry.reference === blockerImport
        )
        assert.isAbove(initializeAuthIndex, -1)
        assert.isAbove(blockerIndex, initializeAuthIndex)
      }
      assert.isTrue(await hasBlockerOnEveryManagedRoute(router, BlockManagedRoutesMiddleware))

      const server = await app.container.make('server')
      const result = await dispatch(server, '/kit/auth/password-reset/inspect', 'POST')
      assert.equal(result.status, 403)
      assert.equal(result.body, 'blocked')
      assert.deepEqual(events, ['blocker:accountKit.auth.passwordReset.inspect:true'])

      const noBlockerApp = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .merge({ rcFileContents: { providers: [loadAccountKitProvider] } })
        .create(pathToFileURL(root + '/'))
        .createApp('web')
      try {
        await noBlockerApp.init()
        await noBlockerApp.boot()
        const noBlockerRouter = await noBlockerApp.container.make('router')
        const noBlockerRoutes = await noBlockerApp.container.make('account_kit.managed_routes')
        noBlockerRoutes.register(noBlockerRouter, registrationOptions())
        noBlockerRouter.commit()
        assert.isAbove(
          (noBlockerRouter.toJSON().root ?? []).filter((route) =>
            route.name?.startsWith('accountKit.')
          ).length,
          0,
          'the negative control must contain committed managed routes'
        )
        assert.isFalse(
          await hasBlockerOnEveryManagedRoute(noBlockerRouter, BlockManagedRoutesMiddleware)
        )
      } finally {
        await noBlockerApp.terminate()
      }
    } finally {
      await app.terminate()
      await rm(root, { recursive: true, force: true })
    }
  }).skip(
    !canResolveAccountKitProvider() && !process.env.CI,
    'requires installed Account Kit or ACCOUNT_KIT_SOURCE'
  )

  for (const covered of [true, false]) {
    test(`deferred coverage checks routes added before server boot with the exempt blocker ${covered ? 'installed' : 'missing'}`, async ({
      assert,
    }) => {
      const root = await temporaryRoot()
      const app = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .create(pathToFileURL(root + '/'))
        .createApp('web')

      try {
        await app.init()
        await app.boot()
        const registration = {
          routes: [
            { name: 'account.password.change', method: 'GET', path: '/account' },
            { name: 'auth.csrf', method: 'GET', path: '/csrf' },
          ],
        }
        app.container.bindValue('account_kit.managed_routes', {
          registration: () => registration,
        } as never)
        app.container.bindValue(NativeAdapter, {
          managedGuard: { name: 'web', strategy: 'session' },
          kit: async () => ({ authentication: { assertGuard: () => {} } }),
        } as never)
        const router = await app.container.make('router')
        const provider = new AccountKitProvider(app)
        await provider.boot()
        await provider.ready()
        assert.isFalse(router.commited)
        assert.isFalse(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(app))

        const named = router.named({ blocker: async () => ({ default: AccountKitBlocker }) })
        let handled = 0
        router
          .get('/account', () => ++handled)
          .as('accountKit.account.password.change')
          .use(named.blocker())
        const csrf = router
          .get('/csrf', () => {
            handled++
            return 'csrf ready'
          })
          .as('accountKit.auth.csrf')
        if (covered) csrf.use(named.blocker())
        const server = await app.container.make('server')
        server.errorHandler(async () => ({ default: ExceptionHandler }))
        await server.boot()
        assert.isTrue(router.commited)

        const response = await dispatch(server, '/csrf')
        assert.equal(response.status, covered ? 200 : 503)
        assert.include(response.body, covered ? 'csrf ready' : 'E_MASQUERADE_UNAVAILABLE')
        assert.equal(accountKitBlockerStatus.hasVerifiedAccountKitBlocker(app), covered)
        assert.equal(handled, covered ? 1 : 0)
      } finally {
        await app.terminate()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  for (const covered of [true, false]) {
    test(`web startup gates managed routes committed before ready with the blocker ${covered ? 'installed' : 'missing'}`, async ({
      assert,
    }) => {
      const root = await temporaryRoot()
      const app = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .merge({ rcFileContents: { providers: [async () => ({ default: AccountKitProvider })] } })
        .create(pathToFileURL(root + '/'))
        .createApp('web')

      try {
        await app.init()
        await app.boot()
        app.container.bindValue('account_kit.managed_routes', {
          registration: () => ({
            routes: [{ name: 'auth.csrf', method: 'GET', path: '/csrf' }],
          }),
        } as never)
        app.container.bindValue(NativeAdapter, {
          managedGuard: { name: 'web', strategy: 'session' },
          kit: async () => ({ authentication: { assertGuard: () => {} } }),
        } as never)
        const router = await app.container.make('router')
        let handled = 0
        const route = router
          .get('/csrf', () => {
            handled++
            return 'csrf ready'
          })
          .as('accountKit.auth.csrf')
        if (covered)
          route.use(
            router.named({ blocker: async () => ({ default: AccountKitBlocker }) }).blocker()
          )
        const server = await app.container.make('server')
        server.errorHandler(async () => ({ default: ExceptionHandler }))

        // As in `bin/server.ts`: the server commits the router before providers become ready.
        const started = app.start(async () => {
          await server.boot()
        })
        if (covered) await started
        else
          await assert.rejects(
            () => started,
            'Account Kit managed-route blocker (AccountKitBlocker) is missing'
          )
        assert.isTrue(router.commited)

        const response = await dispatch(server, '/csrf')
        assert.equal(response.status, covered ? 200 : 503)
        assert.include(response.body, covered ? 'csrf ready' : 'E_MASQUERADE_UNAVAILABLE')
        assert.equal(handled, covered ? 1 : 0)
      } finally {
        await app.terminate()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  test('ready sees HTTP routes and can commit console routes before the Ace report command', async ({
    assert,
  }) => {
    const root = await temporaryRoot()
    const httpObservations: ReadyObservation[] = []
    const httpProvider = readyProbe(httpObservations)
    const httpApp = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [async () => ({ default: httpProvider })],
        },
      })
      .create(pathToFileURL(root + '/'))
      .createApp('web')

    try {
      await httpApp.init()
      await httpApp.boot()
      const router = await httpApp.container.make('router')
      router.get('/http-managed', async () => {}).as('accountKit.auth.login')
      await httpApp.start(async () => {
        const server = await httpApp.container.make('server')
        await server.boot()
      })
      assert.deepEqual(httpObservations, [
        {
          environment: 'web',
          committedAtEntry: true,
          committed: true,
          managedRoutes: ['accountKit.auth.login'],
        },
      ])
    } finally {
      await httpApp.terminate()
      await rm(root, { recursive: true, force: true })
    }

    const aceObservations: ReadyObservation[] = []
    const aceProvider = readyProbe(aceObservations, true)
    let aceRouter: Router | undefined
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        config: { masquerade: defineConfig(fixture().config) },
        rcFileContents: {
          commands: [() => import('./helpers/commands.js')],
          providers: [
            () => import('./helpers/auth_manager_provider.js'),
            async () => ({ default: aceProvider }),
          ],
        },
      })
      .create(new URL('../', import.meta.url))

    await ignitor
      .ace()
      .configure(async (app) => {
        await app.boot()
        aceRouter = await app.container.make('router')
        aceRouter.get('/console-managed', async () => {}).as('accountKit.auth.login')
      })
      .handle(['masquerade:routes'])

    assert.deepEqual(aceObservations, [
      {
        environment: 'console',
        committedAtEntry: false,
        committed: true,
        managedRoutes: ['accountKit.auth.login'],
      },
    ])
    assert.isTrue(aceRouter!.commited)
    assert.include(
      (aceRouter!.toJSON().root ?? []).map((route) => route.name),
      'accountKit.auth.login'
    )
  })
})
