import { fixture } from './helpers/core.ts'
import { defineConfig } from '../src/define_config.ts'
import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { Kernel } from '@adonisjs/core/ace'
import { inspectRouteCoverage } from '../commands/routes.ts'
import { sensitive } from '../src/integration/route_metadata.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import AccountKitProvider from '../providers/account_kit_provider.ts'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'

test.group('masquerade:routes Ace command', () => {
  test('reports routes from the actual router grouped by guard and marker', async ({ assert }) => {
    const app = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        config: { masquerade: defineConfig(fixture().config) },
        rcFileContents: {
          commands: [() => import('./helpers/commands.js')],
          providers: [() => import('./helpers/auth_manager_provider.js')],
        },
      })
      .create(new URL('../', import.meta.url))
      .createApp('web')
    await app.init()
    await app.boot()
    try {
      const router = await app.container.make('router')
      const auth = router.named({
        auth: async () => ({ default: AuthMiddleware }),
        masquerade: () => import('../src/route_marker_middleware/main.ts'),
      })
      const route = router
        .get('/admin/accounts', async () => {})
        .middleware([auth.auth({ guards: ['web'] }), sensitive()])
        .toJSON()
      assert.deepEqual(
        [...route.middleware.all()]
          .filter((entry) => typeof entry === 'object')
          .map((entry) => ({
            name: (entry as { name?: string }).name,
            args: (entry as { args?: unknown }).args,
          })),
        [
          { name: 'auth', args: { guards: ['web'] } },
          { name: 'masquerade', args: { marker: 'sensitive' } },
        ]
      )
      const packageControl = router
        .post('/masquerade/start', [() => import('../src/http/masquerade_controller.js'), 'start'])
        .middleware(auth.auth({ guards: ['web'] }))
        .toJSON()
      const controllerModule = await import('../src/http/masquerade_controller.js')
      class BusinessController {
        async start() {}
      }
      const reexportDoesNotProveControl = router
        .post('/business/start', [
          async () => ({
            default: BusinessController,
            MasqueradeController: controllerModule.default,
          }),
          'start',
        ])
        .middleware(auth.auth({ guards: ['web'] }))
        .toJSON()
      const misleadingHostName = router
        .post('/admin/logout/export', async () => {})
        .as('admin.logout.export')
        .middleware(auth.auth({ guards: ['web'] }))
        .toJSON()
      const exactHostNameCollision = router
        .post('/reports/export', async () => {})
        .as('logout')
        .middleware(auth.auth({ guards: ['web'] }))
        .toJSON()
      const unresolvedStringController = router
        .post('/legacy/masquerade/start', 'MasqueradeController.start')
        .middleware(auth.auth({ guards: ['web'] }))
        .toJSON()
      const implicitDefault = router
        .get('/implicit-default', async () => {})
        .middleware(auth.auth())
        .toJSON()
      const explicitDefault = router
        .get('/explicit-default', async () => {})
        .middleware(auth.auth({ guards: ['default'] }))
        .toJSON()
      const mixedEffectiveFirst = router
        .get('/mixed-effective-first', async () => {})
        .middleware(auth.auth({ guards: ['web_effective', 'web'] }))
        .toJSON()
      const mixedRawFirst = router
        .get('/mixed-raw-first', async () => {})
        .middleware(auth.auth({ guards: ['web', 'web_effective'] }))
        .toJSON()
      const allEffectiveAliases = router
        .get('/all-effective-aliases', async () => {})
        .middleware(auth.auth({ guards: ['web_effective', 'support_effective'] }))
        .toJSON()
      const mixedEffectiveTransports = router
        .get('/mixed-effective-transports', async () => {})
        .middleware(auth.auth({ guards: ['web_effective', 'api_effective'] }))
        .toJSON()
      const namedMarker = router
        .post('/named/billing', async () => {})
        .use(auth.auth({ guards: ['web_effective'] }))
        .use(auth.masquerade({ marker: 'sensitive' }))
        .toJSON()
      const missingGuard = router
        .post('/preferences', async () => {})
        .use(auth.masquerade({ marker: 'allowMutation' }))
        .toJSON()
      const publicLogin = router
        .post('/sign-in', async () => {})
        .as('login')
        .toJSON()
      const sections = await inspectRouteCoverage(
        {
          root: [
            route,
            namedMarker,
            missingGuard,
            publicLogin,
            packageControl,
            reexportDoesNotProveControl,
            misleadingHostName,
            exactHostNameCollision,
            unresolvedStringController,
            implicitDefault,
            explicitDefault,
            mixedEffectiveFirst,
            mixedRawFirst,
            allEffectiveAliases,
            mixedEffectiveTransports,
          ],
        },
        'web',
        'web_effective',
        ['web_effective', 'support_effective', 'api_effective'],
        { web_effective: 'web', support_effective: 'web', api_effective: 'api' }
      )
      const report = sections.join('\n')
      assert.include(report, 'web\n')
      assert.include(report, 'GET')
      assert.include(report, '/admin/accounts')
      assert.isBelow(report.indexOf('/admin/accounts'), report.indexOf('/masquerade/start'))
      assert.isBelow(report.indexOf('/masquerade/start'), report.indexOf('/business/start'))
      assert.include(report, 'sensitive')
      const guardDiagnostic = 'business marker needs compatible effective auth'
      assert.include(
        report,
        `/admin/accounts [RAW-GUARD BUSINESS READ] (sensitive,${guardDiagnostic})`
      )
      assert.include(
        report,
        `/preferences [UNCLASSIFIED MUTATION] (allowMutation,${guardDiagnostic})`
      )
      assert.include(report, '/sign-in [UNCLASSIFIED MUTATION] (name-inferred; review handler)')
      const namedLine = report.split('\n').find((line) => line.includes('/named/billing'))
      assert.include(namedLine, '/named/billing [BUSINESS MUTATION] (sensitive)')
      assert.include(report, 'RAW-GUARD BUSINESS')
      assert.include(report, '/masquerade/start [CONTROL MUTATION]')
      assert.include(report, '/business/start [RAW-GUARD BUSINESS MUTATION]')
      assert.include(
        report,
        '/reports/export [POSSIBLE CONTROL MUTATION] (name-inferred; review handler)'
      )
      assert.include(report, '/admin/logout/export [RAW-GUARD BUSINESS MUTATION]')
      assert.include(report, '/legacy/masquerade/start [RAW-GUARD BUSINESS MUTATION]')
      assert.include(report, 'unresolved handler')
      assert.include(report, 'web_effective\n')
      assert.include(report, '/implicit-default')
      assert.include(report, 'default\n')
      assert.include(report, '/explicit-default')
      assert.match(
        report,
        /\/mixed-effective-first.*unsupported mixed effective\/non-effective guards/
      )
      assert.match(report, /\/mixed-raw-first.*unsupported mixed effective\/non-effective guards/)
      assert.include(report, '/all-effective-aliases')
      assert.match(
        report,
        /\/mixed-effective-transports.*unsupported distinct effective credential transports/
      )
      assert.notMatch(
        report,
        /\/all-effective-aliases.*unsupported distinct effective credential transports/
      )
      assert.equal(report.match(/unsupported mixed effective\/non-effective guards/g)?.length, 4)
      assert.match(report, /default\n[\s\S]*\/explicit-default/)
      assert.include(report, '/explicit-default [UNCLASSIFIED READ] (auth guard is not registered)')
    } finally {
      await app.terminate()
    }
  })

  test('is discoverable by the package Ace loader', async ({ assert }) => {
    const commands = await import('./helpers/commands.js')
    const metadata = await commands.getMetaData()
    const reportMetadata = metadata.find((entry) => entry.commandName === 'masquerade:routes')
    assert.exists(reportMetadata)
    const command = await commands.getCommand(reportMetadata!)
    assert.equal(command?.commandName, 'masquerade:routes')
  })

  test('verifies unmarked host routes by exact domain, methods, and pattern', async ({
    assert,
  }) => {
    const app = await createConsoleApp()
    try {
      const router = await app.container.make('router')
      const middleware = router.named({ auth: async () => ({ default: AuthMiddleware }) })
      router.post('/sign-in', async () => {}).as('login')
      router.get('/help', async () => {})
      router.get('/operator', async () => {}).use(middleware.auth({ guards: ['web'] }))
      router
        .group(() => router.get('/operator', async () => {}).use(middleware.auth()))
        .domain('support.example.test')
      router
        .post('/masquerade/stop', `${controllerSpecifier}.stop`)
        .use(middleware.auth({ guards: ['web'] }))

      const kernel = new Kernel(app)
      kernel.addLoader(() => import('./helpers/commands.js'))
      const findings: string[] = []
      const sections: string[] = []
      kernel.ui.logger.info = (message) => {
        sections.push(String(message))
      }
      kernel.ui.logger.error = (message) => {
        findings.push(String(message))
      }

      const report = await kernel.exec('masquerade:routes', [])
      assert.equal(report.exitCode, 0)
      assert.deepEqual(findings, [])
      assert.include(sections.join('\n'), '/masquerade/stop [CONTROL MUTATION]')

      const unreviewed = await kernel.exec('masquerade:routes', [
        '--verify',
        '--allow-outside-effective=root POST /sign-in',
        '--allow-outside-effective=root GET /operator',
        '--allow-outside-effective=support.example.test GET,HEAD /operator',
      ])
      assert.equal(unreviewed.exitCode, 1)
      assert.sameMembers(findings, [
        'root GET,HEAD /help — outside effective guard; review route intent',
        'root GET,HEAD /operator — outside effective guard; review route intent',
        'root GET /operator — unused --allow-outside-effective entry',
        'support.example.test GET,HEAD /operator — unused --allow-outside-effective entry',
      ])

      findings.length = 0
      const reviewed = await kernel.exec('masquerade:routes', [
        '--verify',
        '--allow-outside-effective=root POST /sign-in',
        '--allow-outside-effective=root GET,HEAD /help',
        '--allow-outside-effective=root GET,HEAD /operator',
      ])
      assert.equal(reviewed.exitCode, 0)
      assert.deepEqual(findings, [])
    } finally {
      await app.terminate()
    }
  })

  test('verification accepts empty guard options and still refuses unregistered auth despite a host exclusion', async ({
    assert,
  }) => {
    const app = await createConsoleApp()
    try {
      const router = await app.container.make('router')
      const middleware = router.named({ auth: async () => ({ default: AuthMiddleware }) })
      router.get('/peter-parker', async () => {}).use(middleware.auth({ guards: [] }))
      router.get('/bruce-wayne', async () => {}).use(middleware.auth([] as never))
      router.get('/diana-prince', async () => {}).use(middleware.auth({ guards: ['unknown'] }))
      const kernel = new Kernel(app)
      kernel.addLoader(() => import('./helpers/commands.js'))
      const findings: string[] = []
      kernel.ui.logger.info = () => {}
      kernel.ui.logger.error = (message) => {
        findings.push(String(message))
      }
      const report = await kernel.exec('masquerade:routes', [
        '--verify',
        '--allow-outside-effective=root GET,HEAD /diana-prince',
      ])
      assert.equal(report.exitCode, 1)
      assert.sameMembers(findings, [
        'root GET,HEAD /diana-prince — auth guard is not registered',
        'root GET,HEAD /diana-prince — unused --allow-outside-effective entry',
      ])
    } finally {
      await app.terminate()
    }
  })

  test('verification rejects marked and managed coverage problems even with exclusions', async ({
    assert,
  }) => {
    const app = await createConsoleApp()
    try {
      const router = await app.container.make('router')
      const middleware = router.named({ auth: async () => ({ default: AuthMiddleware }) })
      router
        .post('/preferences', async () => {})
        .use(sensitive())
        .as('logout')
      router
        .get('/projects', async () => {})
        .use(middleware.auth({ guards: ['web_effective', 'web'] }))
      router.post('/masquerade/stop', `${controllerSpecifier}.stop`).use(middleware.auth())
      router.post('/account/managed', async () => {}).as('accountKit.fixture')

      const kernel = new Kernel(app)
      kernel.addLoader(() => import('./helpers/commands.js'))
      const findings: string[] = []
      kernel.ui.logger.info = () => {}
      kernel.ui.logger.error = (message) => {
        findings.push(String(message))
      }
      const excluded = await kernel.exec('masquerade:routes', [
        '--verify',
        '--allow-outside-effective=root POST /preferences',
      ])
      assert.equal(excluded.exitCode, 1)
      assert.sameMembers(findings, [
        'root POST /preferences — business marker needs compatible effective auth',
        'root GET,HEAD /projects — incompatible effective guards',
        'root POST /masquerade/stop — package control needs one raw guard with a native adapter',
        'root POST /account/managed — managed-route blocker (AccountKitBlocker) missing or unverified',
        'root POST /preferences — unused --allow-outside-effective entry',
      ])
    } finally {
      await app.terminate()
    }
  })

  test('checks the native adapter map for package controls and accepts reviewed raw host routes', async ({
    assert,
  }) => {
    const app = await createConsoleApp()
    try {
      const auth = await app.container.make('auth.manager')
      const rawFactory = () => ({})
      Object.assign(auth.config.guards, { secondary: rawFactory, host_raw: rawFactory })
      const native = await app.container.make(NativeAdapter)
      const authenticateActor = native.authenticateActor.bind(native)
      app.container.bindValue(NativeAdapter, {
        authority: native.authority,
        authenticateActor,
        adapters: {
          web: native,
          secondary: { authority: native.authority, authenticateActor, guard: 'secondary' },
        },
      })

      const router = await app.container.make('router')
      const middleware = router.named({ auth: async () => ({ default: AuthMiddleware }) })
      const controller = () => import('../src/http/masquerade_controller.js')
      router
        .post('/secondary/stop', [controller, 'stop'])
        .use(middleware.auth({ guards: ['secondary'] }))
        .as('secondary.stop')
      router
        .post('/host/stop', [controller, 'stop'])
        .use(middleware.auth({ guards: ['host_raw'] }))
        .as('host.stop')
      router.get('/operator', async () => {}).use(middleware.auth({ guards: ['host_raw'] }))

      const kernel = new Kernel(app)
      kernel.addLoader(() => import('./helpers/commands.js'))
      const findings: string[] = []
      kernel.ui.logger.info = () => {}
      kernel.ui.logger.error = (message) => {
        findings.push(String(message))
      }
      const command = await kernel.exec('masquerade:routes', [
        '--verify',
        '--allow-outside-effective=root GET,HEAD /operator',
        '--allow-outside-effective=root POST /host/stop',
      ])
      assert.equal(command.exitCode, 1)
      assert.sameMembers(findings, [
        'root POST /host/stop — package control needs one raw guard with a native adapter',
        'root POST /host/stop — unused --allow-outside-effective entry',
      ])
    } finally {
      await app.terminate()
    }
  })

  for (const coverage of ['covered', 'missing', 'no provider'] as const)
    test(`verifies Account Kit routes itself in a test environment (${coverage})`, async ({
      assert,
    }) => {
      const app = await createConsoleApp({
        environment: 'test',
        accountKitProvider: coverage !== 'no provider',
      })
      try {
        const router = await app.container.make('router')
        const csrf = router.get('/csrf', async () => {}).as('accountKit.auth.csrf')
        if (coverage === 'covered')
          csrf.use(
            router.named({ blocker: async () => ({ default: AccountKitBlocker }) }).blocker()
          )

        const kernel = new Kernel(app)
        kernel.addLoader(() => import('./helpers/commands.js'))
        const findings: string[] = []
        kernel.ui.logger.info = () => {}
        kernel.ui.logger.error = (message) => {
          findings.push(String(message))
        }
        const command = await kernel.exec(
          'masquerade:routes',
          coverage === 'no provider' ? [] : ['--verify']
        )
        assert.deepEqual(
          findings,
          coverage === 'missing'
            ? [
                'Account Kit routes failed verification (blocker_missing): Account Kit managed-route blocker (AccountKitBlocker) is missing',
                'root GET,HEAD /csrf — managed-route blocker (AccountKitBlocker) missing or unverified',
              ]
            : []
        )
        assert.equal(command.exitCode, coverage === 'missing' ? 1 : 0)
      } finally {
        await app.terminate()
      }
    })

  test('runs through Ace and commits registered routes before reporting them', async ({
    assert,
  }) => {
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        config: { masquerade: defineConfig(fixture().config) },
        rcFileContents: {
          commands: [() => import('./helpers/commands.js')],
          providers: [() => import('./helpers/auth_manager_provider.js')],
        },
      })
      .create(new URL('../', import.meta.url))
    let registeredRoutes!: () => string[]
    await ignitor
      .ace()
      .configure(async (app) => {
        await app.boot()
        const router = await app.container.make('router')
        router.get('/ace-coverage-probe', async () => {})
        registeredRoutes = () =>
          Object.values(router.toJSON())
            .flat()
            .map((route) => route.pattern)
      })
      .handle(['masquerade:routes'])
    assert.include(registeredRoutes(), '/ace-coverage-probe')
  })

  test('uses the runtime authority guard when the config leaves it to the native adapter', async ({
    assert,
  }) => {
    process.exitCode = 0
    const kernel = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        config: { masquerade: defineConfig({ ...fixture().config, authority: undefined }) },
        rcFileContents: {
          commands: [() => import('./helpers/commands.js')],
          providers: [() => import('./helpers/auth_manager_provider.js')],
        },
      })
      .create(new URL('../', import.meta.url))
      .ace()
    await kernel
      .configure(async (app) => {
        await app.boot()
        app.container.bindValue('masquerade.runtime', {
          config: { authority: { guard: 'web' } },
        } as never)
      })
      .handle(['masquerade:routes'])
    const exitCode = process.exitCode
    process.exitCode = 0
    assert.equal(exitCode, 0)
  })
})

class AuthMiddleware {
  async handle(_ctx: unknown, next: () => Promise<unknown>, _options?: { guards: string[] }) {
    await next()
  }
}

const controllerSpecifier = new URL('../src/http/masquerade_controller.ts', import.meta.url).href

async function createConsoleApp(
  options: { environment?: 'console' | 'test'; accountKitProvider?: boolean } = {}
) {
  const f = fixture()
  const app = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      config: { masquerade: defineConfig(f.config) },
      rcFileContents: {
        providers: [
          () => import('./helpers/auth_manager_provider.js'),
          ...(options.accountKitProvider ? [async () => ({ default: AccountKitProvider })] : []),
        ],
      },
    })
    .create(new URL('../', import.meta.url), { importer: (specifier) => import(specifier) })
    .createApp(options.environment ?? 'console')
  await app.init()
  await app.boot()
  app.container.bindValue(NativeAdapter, {
    authority: f.config.authority,
    authenticateActor: () => f.dependencies.authenticateActor({}),
    managedGuard: { name: 'web', strategy: 'session' },
    kit: async () => ({ authentication: { assertGuard: () => {} } }),
  } as never)
  // Account Kit's registration for the one managed route the Account Kit tests mount.
  app.container.bindValue('account_kit.managed_routes', {
    registration: () => ({ routes: [{ name: 'auth.csrf', method: 'GET', path: '/csrf' }] }),
  } as never)
  await app.start(() => {})
  return app
}
