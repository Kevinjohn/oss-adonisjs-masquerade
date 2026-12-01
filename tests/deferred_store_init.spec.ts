import { spawnSync } from 'node:child_process'
import { test } from '@japa/runner'

test.group('deferred store initialisation', () => {
  test('allows config/masquerade.ts to import db from @adonisjs/lucid/services/db and fakes services/main', async ({
    assert,
  }) => {
    const script = `
      import { strict as assert } from 'node:assert'
      import { IgnitorFactory } from '@adonisjs/core/factories'
      import { HttpContextFactory } from '@adonisjs/core/factories/http'
      import { AuthManager, symbols } from '@adonisjs/auth'
      import { defineConfig } from './index.ts'
      import { effectiveSessionGuard } from './src/auth/main.ts'
      import { sessionAuthority } from './src/native/main.ts'
      import { NativeAdapter } from './src/integration/native_adapter.ts'
      import {
        LucidControlStore,
        createMasqueradeEventsTableV1,
        createMasqueradeModesTableV1,
      } from './src/stores/lucid.ts'
      import { fakeMasquerade } from './src/testing/main.ts'

      const users = new Map([
        ['a', { id: 'a', incarnation: 'inc-a', stamp: 'stamp-a' }],
        ['b', { id: 'b', incarnation: 'inc-b', stamp: 'stamp-b' }],
      ])
      const userProvider = {
        [symbols.PROVIDER_REAL_USER]: undefined,
        createUserForGuard: async (user) => ({ getId: () => user.id, getOriginal: () => user }),
        findById: async (id) => {
          const user = users.get(String(id))
          return user ? { getId: () => user.id, getOriginal: () => user } : null
        },
      }
      const native = sessionAuthority({
        namespace: 'deferred_db_test',
        guard: 'web',
        provider: userProvider,
        incarnation: (user) => user.incarnation,
        securityStamp: (user) => user.stamp,
        isActive: () => true,
      })

      let dbModule
      let storeCreations = 0
      const masqueradeConfig = defineConfig({
        authority: native.authority,
        permissions: { canMasquerade: async () => true },
        store: async () => {
          storeCreations++
          // Uses the default db service import populated by app.booted().
          return new LucidControlStore(dbModule.default.connection())
        },
        contextEnforcement: 'enforce',
        retention: { days: 30 },
      })

      const ignitor = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .merge({
          config: {
            masquerade: masqueradeConfig,
            database: {
              connection: 'sqlite',
              connections: {
                sqlite: {
                  client: 'better-sqlite3',
                  connection: { filename: ':memory:' },
                  useNullAsDefault: true,
                },
              },
            },
          },
          rcFileContents: {
            providers: [
              () => import('@adonisjs/lucid/database_provider'),
              () => import('./providers/masquerade_provider.ts'),
            ],
          },
        })
        .create(new URL('./', import.meta.url))

      const app = ignitor.createApp('web')
      await app.init()
      // Import @adonisjs/lucid/services/db after app.init() (same lifecycle point as config/masquerade.ts).
      dbModule = await import('@adonisjs/lucid/services/db')
      app.container.bindValue(NativeAdapter, native)

      const raw = {
        resolver: async () => (ctx) => {
          const guard = {
            [symbols.GUARD_KNOWN_EVENTS]: undefined,
            driverName: 'session',
            user: undefined,
            authenticationAttempted: false,
            isAuthenticated: false,
            async authenticate() {
              guard.authenticationAttempted = true
              guard.user = users.get('a')
              guard.isAuthenticated = true
              return guard.user
            },
            async check() {
              await guard.authenticate()
              return true
            },
            getUserOrFail() {
              return guard.user
            },
            authenticateAsClient: async (user) => ({ session: { userId: user.id } }),
          }
          return guard
        },
      }
      app.container.singleton('auth.manager', async () => {
        const effectiveFactory = await effectiveSessionGuard(raw).resolver('web_effective', app)
        const rawFactory = await raw.resolver()
        return new AuthManager({
          default: 'web_effective',
          guards: { web: rawFactory, web_effective: effectiveFactory },
        })
      })

      await app.boot()
      // Store was not created during boot(); db service is now resolved via app.booted().
      assert.equal(storeCreations, 0)
      assert.ok(dbModule.default, 'db service should be resolved after app.boot()')

      // Create the masquerade tables on the in-memory SQLite connection before starting.
      await dbModule.default.connection().schema.createTable('masquerade_modes', (table) => {
        createMasqueradeModesTableV1(table)
      })
      await dbModule.default.connection().schema.createTable('masquerade_events', (table) => {
        createMasqueradeEventsTableV1(table)
      })

      await app.start(() => {})
      assert.equal(storeCreations, 1)

      const { default: serviceRuntime } = await import('./services/main.ts')
      const containerRuntime = await app.container.make('masquerade.runtime')
      assert.strictEqual(serviceRuntime, containerRuntime)

      const ctx = new HttpContextFactory().create()
      const auth = await app.container.make('auth.manager')
      ctx.auth = auth.createAuthenticator(ctx)
      ctx.containerResolver = app.container.createResolver()

      // Real SQLite query through db.connection() succeeds.
      const idle = await serviceRuntime.service.status(ctx)
      assert.equal(idle.isMasquerading, false)

      // fakeMasquerade reaches services/main as well as container resolutions.
      const fakeView = { isMasquerading: false, contextToken: 'from-fake-scope' }
      {
        using _fake = await fakeMasquerade(app, { status: async () => fakeView })
        assert.deepEqual(await serviceRuntime.service.status(ctx), fakeView)
        assert.deepEqual(await containerRuntime.service.status(ctx), fakeView)
      }
      const restored = await serviceRuntime.service.status(ctx)
      assert.notEqual(restored.contextToken, 'from-fake-scope')

      await app.terminate()
    `

    const result = spawnSync(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--input-type=module', '--eval', script],
      {
        cwd: new URL('../', import.meta.url),
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'test' },
      }
    )

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  })
})
