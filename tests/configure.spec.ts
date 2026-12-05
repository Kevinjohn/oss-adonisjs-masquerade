// The configure hook's scaffold: generated files, optional stubs, prompts and fail-closed exits.
// Native Ace coverage lives in configure_ace.spec.ts.
// Fixtures: configureFixture() and readScaffold() at the end of this file.
import { test } from '@japa/runner'
import { errors as authErrors } from '@adonisjs/auth'
import { FileSystem } from '@japa/file-system'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stubsRoot } from '../index.ts'
import { configure } from '../configure.ts'
import { pathToFileURL } from 'node:url'
import { Database } from '@adonisjs/lucid/database'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import { Emitter } from '@adonisjs/core/events'
import { Logger } from '@adonisjs/core/logger'
import { sqlFixture } from './helpers/sql_store.ts'

test.group('Masquerade configure scaffold', (group) => {
  group.each.timeout(30_000)

  test('scaffold inspection rethrows filesystem errors other than missing paths', async ({
    assert,
  }) => {
    const readFailureRoot = await mkdtemp(join(tmpdir(), 'masquerade-configure-read-failure-'))
    try {
      const path = join(readFailureRoot, 'app/services/masquerade_user_provider.ts')
      await mkdir(path, { recursive: true })
      let readError: unknown
      try {
        await listScaffoldPaths(readFailureRoot)
      } catch (error) {
        readError = error
      }
      assert.equal((readError as NodeJS.ErrnoException | undefined)?.code, 'EISDIR')
    } finally {
      await rm(readFailureRoot, { recursive: true, force: true })
    }

    const readdirFailureRoot = await mkdtemp(join(tmpdir(), 'masquerade-configure-list-failure-'))
    try {
      await mkdir(join(readdirFailureRoot, 'database'), { recursive: true })
      await writeFile(join(readdirFailureRoot, 'database/migrations'), 'not a directory')
      let readdirError: unknown
      try {
        await listScaffoldPaths(readdirFailureRoot)
      } catch (error) {
        readdirError = error
      }
      assert.equal((readdirError as NodeJS.ErrnoException | undefined)?.code, 'ENOTDIR')
    } finally {
      await rm(readdirFailureRoot, { recursive: true, force: true })
    }
  })

  test('generates fail-closed files and additive wiring, skips existing files, and force replaces them', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const first = f.command({ namespace: 'support', guard: 'web' })
      await configure(first as never)
      const output = await readScaffold(f.root)
      assert.include(output.config, 'namespace: "support"')
      assert.include(output.config, 'guard: "web"')
      assert.include(output.config, "logger: (app) => app.container.make('logger')")
      assert.include(output.config, "contextEnforcement: 'enforce'")
      assert.include(output.config, "retention: 'host-managed'")
      assert.include(output.config, 'return false')
      assert.include(
        output.config,
        "import { userProvider } from '#services/masquerade_user_provider'"
      )
      assert.isFalse(output.config.includes("incarnation: 'id'"))
      assert.isFalse(output.config.includes('isActive: () => true'))
      assert.include(
        output.config,
        'Configure immutable account incarnation and security stamp callbacks'
      )
      assert.include(output.config, 'securityStamp: stampFrom<User>')
      assert.include(output.userProvider, "model: () => import('#models/user')")
      assert.include(output.nativeProvider, 'bindValue(NativeAdapter, nativeAdapter)')
      assert.notInclude(
        await listScaffoldPaths(f.root),
        'app/middleware/masquerade_context_middleware.ts'
      )
      assert.isTrue(
        first.messages.some((message) =>
          message.includes(
            "Register () => import('@kevinjohn/adonisjs-masquerade/masquerade_context_middleware') as router middleware"
          )
        )
      )
      assert.isUndefined(output.banner)
      assert.isUndefined(output.statusMiddleware)
      assert.isUndefined(output.formController)
      assert.include(
        output.migration,
        'this.schema.createTable(this.tableName, createMasqueradeModesTableV1)'
      )
      assert.include(
        output.eventsMigration,
        'this.schema.createTable(this.tableName, createMasqueradeEventsTableV1)'
      )
      assert.include(output.migration, 'MASQUERADE_MODES_TABLE,')
      assert.include(output.migration, 'protected tableName = MASQUERADE_MODES_TABLE')
      assert.include(output.eventsMigration, 'MASQUERADE_EVENTS_TABLE,')
      assert.include(output.eventsMigration, 'protected tableName = MASQUERADE_EVENTS_TABLE')
      assert.include(output.migration, 'async up()')
      assert.include(output.migration, 'async down()')
      assert.deepEqual(f.registered, [
        '#providers/masquerade_native_provider',
        '@kevinjohn/adonisjs-masquerade/masquerade_provider',
        '@kevinjohn/adonisjs-masquerade/commands',
        'named:masquerade:@kevinjohn/adonisjs-masquerade/route_marker_middleware',
      ])
      assert.isTrue(first.messages.some((message) => message.includes('effectiveSessionGuard')))
      assert.isTrue(
        first.messages.some((message) =>
          message.includes('runtime.registerRoutes(router, { auth: middleware.auth, guard: "web"')
        )
      )
      assert.isTrue(first.messages.some((message) => message.includes('node ace migration:run')))
      assert.isTrue(
        first.messages.some((message) =>
          message.includes('Context enforcement starts in enforce mode')
        )
      )
      assert.equal(await readFile(join(f.root, 'start/kernel.ts'), 'utf8'), 'host kernel')
      assert.equal(await readFile(join(f.root, 'start/routes.ts'), 'utf8'), 'host routes')

      const configPath = join(f.root, 'config/masquerade.ts')
      await writeFile(
        configPath,
        output.config.replace("contextEnforcement: 'enforce'", "contextEnforcement: 'report'")
      )
      const before = await snapshot(f.root)
      const second = f.command({ namespace: 'support', guard: 'web' })
      await configure(second as never)
      assert.equal(second.exitCode, 0, second.errors.join('\n'))
      assert.include(
        second.messages[0],
        'Kept the existing Masquerade files app/services/masquerade_user_provider.ts, config/masquerade.ts, providers/masquerade_native_provider.ts.'
      )
      assert.deepEqual(await snapshot(f.root), before)

      const pathsBeforeForce = await listScaffoldPaths(f.root)
      const migrationPathsBeforeForce = pathsBeforeForce.filter((path) =>
        path.startsWith('database/migrations/')
      )
      await writeFile(join(f.root, 'unrelated.txt'), 'untouched')
      const forced = f.command({ namespace: 'support', guard: 'web' }, true)
      await configure(forced as never)
      assert.include(forced.messages[0], '--force replaces the existing Masquerade files')
      const forcedConfig = await readFile(configPath, 'utf8')
      assert.include(forcedConfig, 'namespace: "support"')
      assert.include(forcedConfig, "contextEnforcement: 'enforce'")
      const pathsAfterForce = await listScaffoldPaths(f.root)
      assert.deepEqual(
        pathsAfterForce.filter((path) => path.startsWith('database/migrations/')),
        migrationPathsBeforeForce
      )
      assert.equal(await readFile(join(f.root, 'unrelated.txt'), 'utf8'), 'untouched')
    } finally {
      await f.dispose()
    }
  })

  test('generates the host-owned form controller only when requested', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      const configured = f.command({ namespace: 'support', guard: 'web', formController: true })
      await configure(configured as never)

      const output = await readScaffold(f.root)
      assert.include(output.formController!, 'class MasqueradeFormController')
      assert.include(output.formController!, 'function acceptsHtmlForm(ctx: HttpContext): boolean')
      assert.include(output.formController!, 'ctx.session.flash({ masquerade: message })')
      assert.include(output.formController!, 'MasqueradeErrorCode')
      assert.include(output.formController!, 'await this.formTransition(ctx, action)')
      assert.include(output.formController!, "return '/'")
      assert.isTrue(
        configured.messages.some((message) =>
          message.includes('Edit app/controllers/masquerade_form_controller.ts')
        )
      )
    } finally {
      await f.dispose()
    }
  })

  test('generates the host-owned status sharing middleware and Edge banner only when requested', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const configured = f.command({ namespace: 'support', guard: 'web', banner: true })
      await configure(configured as never)

      const output = await readScaffold(f.root)
      assert.include(output.banner!, 'You are viewing as account {{ masquerade.targetId }}.</p>')
      assert.include(
        output.banner!,
        "Access: {{ masquerade.access === 'edit' ? 'Can edit' : 'View only' }}.</p>"
      )
      assert.include(output.banner!, 'datetime="{{ masquerade.expiresAt }}">')
      assert.include(output.banner!, '@if(masquerade.stopUrl)')
      assert.include(output.banner!, 'action="{{ masquerade.stopUrl }}">')
      assert.notInclude(output.banner!, 'route(')
      assert.isTrue(
        configured.messages.some((message) =>
          message.includes(
            'as routes named masquerade.status, masquerade.start and masquerade.stop'
          )
        )
      )
      assert.isTrue(
        configured.messages.some((message) =>
          message.includes('The banner shows its stop form only when a POST route is named')
        )
      )
      assert.include(output.banner!, '{{ csrfField() }}')
      assert.include(output.banner!, 'name="_masqueradeContext"')
      assert.include(output.banner!, 'masquerade.contextToken')
      assert.include(output.statusMiddleware!, 'masqueradeEdge.shareEffective(ctx)')
      assert.include(output.statusMiddleware!, 'inertia?.share({ masquerade })')
      assert.notInclude(output.statusMiddleware!, 'ctx.auth.user')
      assert.notInclude(output.statusMiddleware!, 'fullName')
      assert.notInclude(output.statusMiddleware!, 'email')
      assert.include(f.registered, 'router:after:#middleware/share_masquerade_status_middleware')

      const middlewarePath = join(f.root, 'app/middleware/share_masquerade_status_middleware.ts')
      // The temp host has the dependencies linked, but cannot resolve this package as its own.
      const httpModule =
        process.env.TEST_BUILT_EXPORTS === '1'
          ? import.meta.resolve('@kevinjohn/adonisjs-masquerade/http')
          : new URL('../src/http/main.ts', import.meta.url).href
      const source = await readFile(middlewarePath, 'utf8')
      // A host may name its stop route differently; the fake router answers both cases.
      const routerPath = join(f.root, 'fake_router.mjs')
      await writeFile(
        routerPath,
        `export const routes = new Map()
export default { find: (name, domain, method, nameOnly) =>
  nameOnly && method === 'POST' && domain === undefined ? (routes.get(name) ?? null) : null }\n`
      )
      const { routes } = await import(pathToFileURL(routerPath).href)
      await writeFile(
        middlewarePath,
        source
          .replace('@kevinjohn/adonisjs-masquerade/http', httpModule)
          .replace('@adonisjs/core/services/router', pathToFileURL(routerPath).href)
      )
      const module = await import(pathToFileURL(middlewarePath).href)
      const middleware = new module.default()
      const status = {
        isMasquerading: true,
        contextToken: '3.0123456789abcdef0123456789abcdef',
        targetId: 'diana-prince',
        access: 'view',
        startedAt: '2026-10-25T10:00:00.000Z',
        expiresAt: '2026-10-25T10:15:00.000Z',
      }
      let statusReads = 0
      const run = async (kind: string, authenticated: boolean, fail = false) => {
        const edge: Record<string, unknown>[] = []
        const headers = new Map<string, string>()
        const varies: string[][] = []
        const inertia: unknown[] = []
        let continued = false
        let admissionCalled = false
        const runtime = {
          selectGuard: () => ({ kind }),
          async admit() {
            admissionCalled = true
            if (!authenticated)
              throw new authErrors.E_UNAUTHORIZED_ACCESS('Peter Parker is signed out', {
                guardDriverName: 'session',
              })
            if (fail) throw new Error('store unavailable')
            return { view: status }
          },
          service: {
            async status() {
              statusReads++
              if (fail) throw new Error('store unavailable')
              // A second status read could see a concurrently updated row.
              return { ...status, targetId: 'matt-murdock' }
            },
          },
        }
        const ctx = {
          containerResolver: { make: async () => runtime },
          response: {
            header: (name: string, value: string) => headers.set(name, value),
            vary: (names: string[]) => varies.push(names),
          },
          view: { share: (value: Record<string, unknown>) => edge.push(value) },
          inertia: { share: (value: unknown) => inertia.push(value) },
        }
        const result = middleware.handle(ctx as never, async () => {
          continued = true
        })
        let failure: unknown
        try {
          await result
        } catch (error) {
          failure = error
        }
        if (fail && admissionCalled && authenticated)
          assert.equal((failure as Error)?.message, 'store unavailable')
        else if (failure) throw failure
        return { edge, inertia, continued, statusReads, admissionCalled, headers, varies }
      }

      for (const kind of ['none', 'raw']) {
        const skipped = await run(kind, false, true)
        assert.isFalse(skipped.admissionCalled)
        assert.isEmpty(skipped.headers)
      }
      const anonymous = await run('effective', false)
      assert.equal(statusReads, 0)
      assert.isEmpty(anonymous.headers)
      assert.deepEqual(anonymous.edge, [])
      assert.deepEqual(anonymous.inertia, [])
      const anonymousDuringOutage = await run('effective', false, true)
      assert.equal(anonymousDuringOutage.statusReads, 0)
      assert.isTrue(anonymousDuringOutage.continued)
      const authenticated = await run('effective', true)
      assert.equal(statusReads, 0)
      assert.isTrue(authenticated.admissionCalled)
      assert.lengthOf(authenticated.edge, 2)
      assert.deepEqual(authenticated.edge[0].masquerade, status)
      assert.isFunction(authenticated.edge[0].masqueradeContextField)
      assert.deepEqual(authenticated.edge[1], { masquerade: { ...status, stopUrl: undefined } })
      assert.equal(authenticated.headers.get('Cache-Control'), 'private, no-store')
      assert.deepEqual(authenticated.varies, [['Accept', 'X-Masquerade-Context']])
      assert.deepEqual(authenticated.inertia, [{ masquerade: { ...status, stopUrl: undefined } }])
      routes.set('masquerade.stop', { pattern: '/masquerade/stop' })
      const named = await run('effective', true)
      assert.deepEqual(named.edge[1], {
        masquerade: { ...status, stopUrl: '/masquerade/stop' },
      })
      assert.isTrue(authenticated.continued)
      const authenticatedDuringOutage = await run('effective', true, true)
      assert.equal(statusReads, 0)
      assert.isTrue(authenticatedDuringOutage.admissionCalled)
      assert.deepEqual(authenticatedDuringOutage.edge, [])
    } finally {
      await f.dispose()
    }
  })

  test('generates control route drafts on request and preserves an existing limiter', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await f.fs.create('config/limiter.ts', 'export default {}')
      await f.fs.create('start/masquerade_limiter.ts', 'tuned limiter')
      const routes = f.command({ 'namespace': 'support', 'guard': 'web', 'control-routes': true })
      await configure(routes as never)
      assert.equal(routes.exitCode, 0, routes.errors.join('\n'))
      assert.include(
        routes.messages[0],
        'Kept the existing Masquerade files start/masquerade_limiter.ts.'
      )
      assert.isTrue(await f.fs.exists('start/masquerade_routes.ts'))
      assert.equal(await f.fs.contents('start/masquerade_limiter.ts'), 'tuned limiter')
    } finally {
      await f.dispose()
    }
  })

  test('preloads the generated control routes', async ({ assert, fs }) => {
    for (const [flags, preload] of [
      [{ 'control-routes': true }, 'preload:#start/masquerade_routes'],
      [
        { 'control-routes': true, 'form-controller': true },
        'preload:#start/masquerade_form_routes',
      ],
    ] as const) {
      const f = await configureFixture(fs)
      try {
        await f.fs.create('config/limiter.ts', 'export default {}')
        const configured = f.command({ namespace: 'support', guard: 'web', ...flags })
        await configure(configured as never)
        assert.equal(configured.exitCode, 0)
        assert.include(f.registered, preload)
      } finally {
        await f.dispose()
      }
    }
  })

  test('adds optional scaffolds to an existing install without --force', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      const base = await runCommand(f, { namespace: 'support', guard: 'web' })
      assert.equal(base.exitCode, 0)
      const configPath = join(f.root, 'config/masquerade.ts')
      await writeFile(configPath, '// Host-implemented callbacks\n' + (await readFile(configPath)))
      const config = await readFile(configPath)
      const before = await listScaffoldPaths(f.root)
      const migrations = before.filter((path) => path.startsWith('database/migrations/'))

      const banner = await runCommand(f, { namespace: 'support', guard: 'web', banner: true })
      assert.equal(banner.exitCode, 0, banner.errors.join('\n'))
      assert.deepEqual(await readFile(configPath), config)
      const paths = await listScaffoldPaths(f.root)
      for (const file of [
        'app/middleware/share_masquerade_status_middleware.ts',
        'resources/views/components/masquerade/banner.edge',
        'app/controllers/masquerade_form_controller.ts',
      ])
        assert.include(paths, file)
      assert.deepEqual(
        paths.filter((path) => path.startsWith('database/migrations/')),
        migrations
      )
      assert.include(f.registered, 'router:after:#middleware/share_masquerade_status_middleware')
      assert.include(banner.messages[0], 'config/masquerade.ts')
      assert.include(banner.messages[0], 'Rerun with --force to replace every listed file')
    } finally {
      await f.dispose()
    }
  })

  test('generates the form controller and form routes whenever the banner is requested', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await f.fs.create('config/limiter.ts', 'export default {}')
      const flags = {
        'namespace': 'support',
        'guard': 'web',
        'banner': true,
        'control-routes': true,
      }
      const configured = await runCommand(f, flags)
      assert.equal(configured.exitCode, 0)
      assert.isTrue(await f.fs.exists('app/controllers/masquerade_form_controller.ts'))
      assert.isTrue(await f.fs.exists('start/masquerade_form_routes.ts'))
      assert.isFalse(await f.fs.exists('start/masquerade_routes.ts'))
      assert.include(f.registered, 'preload:#start/masquerade_form_routes')
      assert.notInclude(f.registered, 'preload:#start/masquerade_routes')
      assert.include(configured.messages[0], '--banner also generates the form controller')
    } finally {
      await f.dispose()
    }
  })

  test('refuses a second control-route profile and reruns the same profile', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await f.fs.create('config/limiter.ts', 'export default {}')
      const json = { 'namespace': 'support', 'guard': 'web', 'control-routes': true }
      const first = await runCommand(f, json)
      assert.equal(first.exitCode, 0)
      const before = await snapshot(f.root)
      for (const flags of [{ ...json, 'form-controller': true }, { 'form-controller': true }]) {
        const switched = await runCommand(f, { namespace: 'support', guard: 'web', ...flags }, true)
        assert.equal(switched.exitCode, 1)
        assert.match(
          switched.errors[0],
          /^start\/masquerade_routes\.ts .*#start\/masquerade_routes/
        )
        assert.deepEqual(await snapshot(f.root), before)
        assert.isFalse(await f.fs.exists('start/masquerade_form_routes.ts'))
      }
      assert.notInclude(f.registered, 'preload:#start/masquerade_form_routes')
      const rerun = await runCommand(f, json, true)
      assert.equal(rerun.exitCode, 0)
    } finally {
      await f.dispose()
    }

    const preloaded = await configureFixture(fs)
    try {
      await preloaded.fs.create('config/limiter.ts', 'export default {}')
      await preloaded.fs.create(
        'adonisrc.ts',
        "export default { preloads: [() => import('#start/masquerade_form_routes')] }"
      )
      const refused = await runCommand(preloaded, {
        'namespace': 'support',
        'guard': 'web',
        'control-routes': true,
      })
      assert.equal(refused.exitCode, 1)
      assert.include(refused.errors[0], '#start/masquerade_form_routes')
      assert.deepEqual(await listScaffoldPaths(preloaded.root), [])
    } finally {
      await preloaded.dispose()
    }
  })

  test('refuses route profiles that duplicate controls mounted by hand in start/routes.ts', async ({
    assert,
    fs,
  }) => {
    const cases = [
      ['runtime.registerRoutes(router, options)', { 'control-routes': true }, 'JSON'],
      ['runtime.registerRoutes(router, options)', { banner: true }, 'JSON'],
      ['runtime.registerRoutes(router, options)', { 'form-controller': true }, 'JSON'],
      ["import('#controllers/masquerade_form_controller')", { 'control-routes': true }, 'form'],
      [
        "import('#controllers/masquerade_form_controller')",
        { 'control-routes': true, 'form-controller': true },
        'form',
      ],
    ] as const
    for (const [routes, flags, profile] of cases) {
      const f = await configureFixture(fs)
      try {
        await f.fs.create('config/limiter.ts', 'export default {}')
        await f.fs.create('start/routes.ts', routes)
        const refused = await runCommand(f, { namespace: 'support', guard: 'web', ...flags })
        assert.equal(refused.exitCode, 1, JSON.stringify(flags))
        assert.match(refused.errors[0], new RegExp(`^start/routes\\.ts .* ${profile} `))
        assert.deepEqual(await listScaffoldPaths(f.root), [])
      } finally {
        await f.dispose()
      }
    }

    const sameProfile = await configureFixture(fs)
    try {
      await sameProfile.fs.create(
        'start/routes.ts',
        "import('#controllers/masquerade_form_controller')"
      )
      const banner = await runCommand(sameProfile, {
        namespace: 'support',
        guard: 'web',
        banner: true,
      })
      assert.equal(banner.exitCode, 0, banner.errors.join('\n'))
    } finally {
      await sameProfile.dispose()
    }
  })

  test('refuses new route files whose guard differs from the kept config', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await f.fs.create('config/limiter.ts', 'export default {}')
      const first = await runCommand(f, { namespace: 'support', guard: 'web' })
      assert.equal(first.exitCode, 0)
      const before = await snapshot(f.root)
      const routes = { 'namespace': 'support', 'control-routes': true }
      const refused = await runCommand(f, { ...routes, guard: 'admin' })
      assert.equal(refused.exitCode, 1)
      assert.match(refused.errors[0], /^config\/masquerade\.ts .* web, but --guard is admin\./)
      assert.deepEqual(await snapshot(f.root), before)

      const configPath = join(f.root, 'config/masquerade.ts')
      const config = await readFile(configPath, 'utf8')
      await writeFile(configPath, config.replace('guard: "web"', 'guard: rawGuardName'))
      const unreadable = await runCommand(f, { ...routes, guard: 'web' })
      assert.equal(unreadable.exitCode, 0, unreadable.errors.join('\n'))
      assert.include(unreadable.warnings[0], 'Could not read the guard in config/masquerade.ts')
      assert.isTrue(await f.fs.exists('start/masquerade_routes.ts'))
    } finally {
      await f.dispose()
    }
  })

  test('reads a numeric namespace as it was typed', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    const argv = process.argv
    process.argv = [...argv, '--namespace=0042']
    try {
      // Ace's parser turns --namespace=0042 into the number 42.
      const configured = f.command({ namespace: 42, guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0)
      assert.include(await readFile(join(f.root, 'config/masquerade.ts'), 'utf8'), '"0042"')
    } finally {
      process.argv = argv
      await f.dispose()
    }
  })

  test('ignores namespace flags in process.argv that Ace did not parse for configure', async ({
    assert,
    fs,
  }) => {
    const argv = process.argv
    try {
      for (const [outer, parsed, expected] of [
        [['--namespace=foo'], 'bar', '"bar"'],
        [['--namespace=0123'], 123, '"0123"'],
        [['--namespace=foo', '--namespace', '0123'], 123, '"0123"'],
        [['--namespace=0050'], 123, '"123"'],
      ] as const) {
        const f = await configureFixture(fs)
        try {
          process.argv = [...argv, ...outer]
          const configured = await runCommand(f, { namespace: parsed, guard: 'web' })
          assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
          assert.include(
            await readFile(join(f.root, 'config/masquerade.ts'), 'utf8'),
            `namespace: ${expected}`
          )
        } finally {
          await f.dispose()
        }
      }
    } finally {
      process.argv = argv
    }
  })

  test('rejects repeated or valueless namespace flags without substituting a prompt', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    const argv = process.argv
    try {
      for (const flag of [true, ['peter-parker', 'matt-murdock']]) {
        const command = f.command({ namespace: flag, guard: 'web' })
        await configure(command as never)
        assert.equal(command.exitCode, 1)
        assert.isEmpty(command.prompts)
        assert.match(command.errors[0], /^Invalid namespace/)
      }
      process.argv = [...argv, '--namespace=0042', '--', '--namespace=0050']
      const command = f.command({ namespace: 42, guard: 'web' })
      await configure(command as never)
      assert.equal(command.exitCode, 0)
      assert.include(await readFile(join(f.root, 'config/masquerade.ts'), 'utf8'), '"0042"')
    } finally {
      process.argv = argv
      await f.dispose()
    }
  })

  test('refuses before writing when the user model the scaffold imports is missing', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await rm(join(f.root, 'app/models/user.ts'))
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 1)
      assert.isTrue(configured.errors.some((message) => message.includes('#models/user')))
      assert.deepEqual(await listScaffoldPaths(f.root), [])
    } finally {
      await f.dispose()
    }
  })

  test('finds the user model through the host #models import map', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      await rm(join(f.root, 'app/models/user.ts'))
      await mkdir(join(f.root, 'src/models'), { recursive: true })
      await writeFile(join(f.root, 'src/models/user.ts'), 'export default class User {}')
      await writeFile(
        join(f.root, 'package.json'),
        JSON.stringify({ imports: { '#models/*': './src/models/*.js' } })
      )
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
    } finally {
      await f.dispose()
    }
  })

  test('writes the migration into the Lucid connection migrations folder', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      f.app.config.set('database', {
        connection: 'main',
        connections: { main: { migrations: { paths: ['./db/schema%23tenant%25/'] } } },
      })
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0)
      const files = await readdir(join(f.root, 'db/schema#tenant%'))
      assert.lengthOf(
        files.filter((file) => /_create_masquerade_(modes|events)\.ts$/.test(file)),
        2
      )
    } finally {
      await f.dispose()
    }
  })

  test('reports a migration path that is not a directory without writing files', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await writeFile(join(f.root, 'schema.txt'), 'not a directory')
      f.app.config.set('database', {
        connection: 'main',
        connections: { main: { migrations: { paths: ['schema.txt'] } } },
      })
      const before = await snapshot(f.root)
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 1)
      assert.deepEqual(configured.errors, [
        'Expected a migration directory at schema.txt. Point the default connection migrations.paths at directories and rerun configure.',
      ])
      assert.deepEqual(await snapshot(f.root), before)
      assert.deepEqual(f.registered, [])
    } finally {
      await f.dispose()
    }
  })

  test('reports a migration destination occupied by an entry that Lucid ignores', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    const now = Date.now
    Date.now = () => 1_700_000_000_000
    try {
      const occupied = 'database/migrations/1700000000000_create_masquerade_modes.ts'
      await mkdir(join(f.root, occupied), { recursive: true })
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 1)
      assert.deepEqual(configured.errors, [
        `The migration destination ${occupied} is occupied by an entry that Lucid ignores. Move it out of the migration directory and rerun configure.`,
      ])
      assert.deepEqual(await listScaffoldPaths(f.root), [occupied])
      assert.deepEqual(f.registered, [])
    } finally {
      Date.now = now
      await f.dispose()
    }
  })

  test('preflights the events destination before generating either migration', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    const now = Date.now
    Date.now = () => 1_700_000_000_000
    try {
      const occupied = 'database/migrations/1700000000001_create_masquerade_events.ts'
      await mkdir(join(f.root, occupied), { recursive: true })
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 1)
      assert.include(
        configured.errors.join('\n'),
        `The migration destination ${occupied} is occupied`
      )
      assert.deepEqual(await listScaffoldPaths(f.root), [occupied])
      assert.deepEqual(f.registered, [])
    } finally {
      Date.now = now
      await f.dispose()
    }
  })

  test('force repairs an interrupted pair while preserving the completed migration', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const flags = { namespace: 'support', guard: 'web' }
      await configure(f.command(flags) as never)
      const directory = join(f.root, 'database/migrations')
      const files = await readdir(directory)
      const modes = files.find((file) => file.endsWith('_create_masquerade_modes.ts'))!
      const events = files.find((file) => file.endsWith('_create_masquerade_events.ts'))!
      const preserved =
        '// Application-owned migration\n' + (await readFile(join(directory, modes), 'utf8'))
      await writeFile(join(directory, modes), preserved)
      await rm(join(directory, events))
      const forced = f.command(flags, true)
      await configure(forced as never)
      assert.equal(forced.exitCode, 0, forced.errors.join('\n'))
      assert.equal(await readFile(join(directory, modes), 'utf8'), preserved)
      const repaired = await readdir(directory)
      assert.lengthOf(
        repaired.filter((file) => file.endsWith('_create_masquerade_events.ts')),
        1
      )
      assert.lengthOf(repaired, 2)
    } finally {
      await f.dispose()
    }
  })

  test('rejects competing events migrations before writing scaffolds', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      const directory = join(f.root, 'database/migrations')
      await mkdir(directory, { recursive: true })
      for (const timestamp of ['1700000000000', '1700000000001']) {
        await writeFile(
          join(directory, `${timestamp}_create_masquerade_events.ts`),
          '// Existing migration'
        )
      }
      const before = await snapshot(f.root)
      const configured = f.command({ namespace: 'support', guard: 'web' }, true)
      await configure(configured as never)
      assert.equal(configured.exitCode, 1)
      assert.include(configured.errors.join('\n'), 'Multiple Masquerade events migrations')
      assert.deepEqual(await snapshot(f.root), before)
      assert.deepEqual(f.registered, [])
    } finally {
      await f.dispose()
    }
  })

  test('stops before writing when config/database.ts exists but fails to parse', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await mkdir(join(f.root, 'config'), { recursive: true })
      await writeFile(join(f.root, 'config/database.ts'), 'export default defineConfig({\n')
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await assert.rejects(
        () => configure(configured as never),
        'Could not parse config/database.ts'
      )
      assert.deepEqual(await listScaffoldPaths(f.root), [])
    } finally {
      await f.dispose()
    }
  })

  test('stops before writing when package.json is not JSON', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      await writeFile(join(f.root, 'package.json'), '{"imports":')
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await assert.rejects(() => configure(configured as never), /JSON/)
      assert.deepEqual(await listScaffoldPaths(f.root), [])
    } finally {
      await f.dispose()
    }
  })

  test('falls back to database/migrations without config/database.ts or package.json', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      await rm(join(f.root, 'config/database.ts'), { force: true })
      await rm(join(f.root, 'package.json'), { force: true })
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
      const files = await readdir(join(f.root, 'database/migrations'))
      assert.lengthOf(
        files.filter((file) => /_create_masquerade_(modes|events)\.ts$/.test(file)),
        2
      )
    } finally {
      await f.dispose()
    }
  })

  test('uses the same absolute RC migration fallback as Lucid', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    const directory = join(f.root, 'schema')
    f.app.rcFile.directories.migrations = directory
    const db = new Database(
      {
        connection: 'primary',
        connections: {
          primary: {
            client: 'better-sqlite3',
            connection: { filename: join(f.root, 'db.sqlite3') },
            useNullAsDefault: true,
          },
        },
      },
      new Logger({ name: 'configure', enabled: false }),
      new Emitter(f.app)
    )
    try {
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
      const runner = new MigrationRunner(db, f.app, { direction: 'up', dryRun: false })
      const migrations = await runner.getList()
      assert.lengthOf(migrations, 2)
      assert.match(migrations[0].name, /^schema\/\d{13}_create_masquerade_modes$/)
      assert.match(migrations[1].name, /^schema\/\d{13}_create_masquerade_events$/)
    } finally {
      await db.manager.closeAll()
      await f.dispose()
    }
  })

  test('reads named database exports before boot and Lucid discovers the generated migration', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs, false)
    const connection = {
      client: 'better-sqlite3' as const,
      connection: { filename: join(f.root, 'db.sqlite3') },
      useNullAsDefault: true,
      migrations: { paths: ['schema/primary'] },
    }
    const db = new Database(
      { connection: 'primary', connections: { primary: connection } },
      new Logger({ name: 'configure', enabled: false }),
      new Emitter(f.app)
    )
    try {
      await writeFile(
        join(f.root, 'config/database.ts'),
        `export const connection = 'primary'\nexport const connections = ${JSON.stringify({ primary: connection })}\n`
      )
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
      const runner = new MigrationRunner(db, f.app, { direction: 'up', dryRun: false })
      const list = await runner.getList()
      assert.lengthOf(list, 2)
      assert.match(list[0].name, /^schema\/primary\/\d{13}_create_masquerade_modes$/)
      assert.match(list[1].name, /^schema\/primary\/\d{13}_create_masquerade_events$/)
    } finally {
      await db.manager.closeAll()
      await f.dispose()
    }
  })

  test('warns when it cannot read a custom migrations path and uses the default folder', async ({
    assert,
    fs,
  }) => {
    const sqlite = "{ client: 'better-sqlite3', migrations: { paths: ['database/custom'] } }"
    for (const [declarations, connections, level] of [
      [`const sqlite = ${sqlite}`, '{ sqlite: sqlite }', 'connections.sqlite'],
      [
        `const base = ${sqlite}`,
        "{ sqlite: { ...base, client: 'better-sqlite3' } }",
        'connections.sqlite',
      ],
      [`const sqlite = ${sqlite}`, '{ sqlite }', 'connections'],
      [
        "const migrations = { paths: ['database/custom'] }",
        "{ sqlite: { client: 'better-sqlite3', migrations: migrations } }",
        'connections.sqlite.migrations',
      ],
      ['', "{ sqlite: { client: 'better-sqlite3' } }", undefined],
    ] as const) {
      const f = await configureFixture(fs, false)
      try {
        await writeFile(
          join(f.root, 'config/database.ts'),
          `import { defineConfig } from '@adonisjs/lucid'\n${declarations}\nexport default defineConfig({ connection: 'sqlite', connections: ${connections} })\n`
        )
        const configured = await runCommand(f, { namespace: 'support', guard: 'web' })
        assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
        assert.deepEqual(
          configured.warnings,
          level
            ? [
                `Could not read ${level} in config/database.ts, so the migrations go to the default folder database/migrations. Move them if your migrations belong elsewhere.`,
              ]
            : []
        )
        assert.lengthOf(await readdir(join(f.root, 'database/migrations')), 2)
      } finally {
        await f.dispose()
      }
    }
  })

  test('force reruns retain the nested migration identity and create the schema once', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    const database = await sqlFixture({ createTables: false })
    const { db } = database
    try {
      await writeFile(
        join(f.root, 'package.json'),
        '{"name":"@kevinjohn/adonisjs-masquerade","type":"module","exports":{"./stores/lucid":"./schema.js"}}'
      )
      await writeFile(
        join(f.root, 'schema.js'),
        `export * from ${JSON.stringify(new URL('../src/stores/lucid.ts', import.meta.url).href)}\n`
      )
      const flags = { namespace: 'support', guard: 'web' }
      const first = f.command(flags)
      await configure(first as never)
      assert.equal(first.exitCode, 0, first.errors.join('\n'))
      const directory = join(f.root, 'database/migrations')
      const files = await readdir(directory)
      files.sort()
      const nested = join(directory, 'prior#archive')
      await mkdir(nested)
      const sources = new Map<string, string>()
      for (const file of files) {
        const source = '// Host migration edit\n' + (await readFile(join(directory, file), 'utf8'))
        sources.set(file, source)
        await rename(join(directory, file), join(nested, file))
        await writeFile(join(nested, file), source)
      }

      const runner = new MigrationRunner(db, f.app, { direction: 'up', dryRun: false })
      const before = await runner.getList()
      assert.deepEqual(
        before,
        files.map((file) => ({
          name: `database/migrations/prior#archive/${file.slice(0, -3)}`,
          status: 'pending',
        }))
      )
      const rerun = f.command(flags)
      await configure(rerun as never)
      assert.equal(rerun.exitCode, 0, rerun.errors.join('\n'))
      assert.deepEqual(await readdir(directory), ['prior#archive'])
      for (const [file, source] of sources)
        assert.equal(await readFile(join(nested, file), 'utf8'), source)
      assert.deepEqual(await runner.getList(), before)

      const forced = f.command(flags, true)
      await configure(forced as never)
      assert.equal(forced.exitCode, 0, forced.errors.join('\n'))
      assert.deepEqual(await readdir(directory), ['prior#archive'])
      for (const [file, source] of sources)
        assert.equal(await readFile(join(nested, file), 'utf8'), source)
      assert.deepEqual(await runner.getList(), before)
      await runner.run()
      assert.isNull(runner.error)
      assert.lengthOf(Object.keys(runner.migratedFiles), 2)
      assert.isTrue(await db.connection().schema.hasTable('masquerade_modes'))
      assert.isTrue(await db.connection().schema.hasTable('masquerade_events'))
      const rollback = new MigrationRunner(db, f.app, {
        direction: 'down',
        dryRun: false,
        batch: 0,
      })
      await rollback.run()
      assert.isNull(rollback.error)
      assert.isFalse(await db.connection().schema.hasTable('masquerade_modes'))
      assert.isFalse(await db.connection().schema.hasTable('masquerade_events'))
    } finally {
      try {
        await database.cleanup()
      } finally {
        await f.dispose()
      }
    }
  })

  test('force reuses a migration from a later Lucid directory and refuses competing migrations', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const paths = ['database/migrations', 'database/archive']
      f.app.config.set('database', {
        connection: 'main',
        connections: { main: { migrations: { paths } } },
      })
      const [primary, archive] = paths.map((path) => join(f.root, path))
      const file = '1700000000000_create_masquerade_modes.ts'
      const archived = join(archive, file)
      const flags = { namespace: 'support', guard: 'web' }
      await mkdir(primary, { recursive: true })
      await mkdir(archive, { recursive: true })
      await writeFile(archived, '// Earlier scaffold')

      const forced = f.command(flags, true)
      await configure(forced as never)
      assert.equal(forced.exitCode, 0, forced.errors.join('\n'))
      const generated = await readdir(primary)
      assert.lengthOf(
        generated.filter((entry) => entry.endsWith('_create_masquerade_events.ts')),
        1
      )
      assert.deepEqual(await readdir(archive), [file])
      assert.equal(await readFile(archived, 'utf8'), '// Earlier scaffold')

      await writeFile(join(primary, file), '// Competing scaffold')
      const before = await snapshot(f.root)
      const duplicate = f.command({ ...flags, namespace: 'changed' }, true)
      await configure(duplicate as never)
      assert.equal(duplicate.exitCode, 1)
      assert.include(duplicate.errors.join('\n'), 'Multiple Masquerade modes migrations')
      assert.deepEqual(await snapshot(f.root), before)
    } finally {
      await f.dispose()
    }
  })

  test('force leaves a discoverable non-TypeScript migration untouched', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      const directory = join(f.root, 'database/migrations/prior')
      await mkdir(directory, { recursive: true })
      const file = join(directory, '1700000000000_create_masquerade_modes.cjs')
      const source = 'module.exports = class ExistingMigration {}'
      await writeFile(file, source)
      const forced = f.command({ namespace: 'support', guard: 'web' }, true)
      await configure(forced as never)
      assert.equal(forced.exitCode, 0, forced.errors.join('\n'))
      assert.equal(await readFile(file, 'utf8'), source)
      const generated = await readdir(join(f.root, 'database/migrations'))
      assert.include(generated, 'prior')
      assert.lengthOf(
        generated.filter((entry) => entry.endsWith('_create_masquerade_events.ts')),
        1
      )
      assert.include(await readdir(join(f.root, 'config')), 'masquerade.ts')
    } finally {
      await f.dispose()
    }
  })

  test('inspects config/database.ts statically before boot even when it imports #start/env', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs, false)
    const previousDbConnection = process.env.DB_CONNECTION
    delete process.env.DB_CONNECTION
    try {
      await mkdir(join(f.root, 'config'), { recursive: true })
      await writeFile(
        join(f.root, 'config/database.ts'),
        `import env from '#start/env'
import { defineConfig } from '@adonisjs/lucid'

const dbConfig = defineConfig({
  connection: env.get('DB_CONNECTION', 'main'),
  connections: {
    main: { migrations: { paths: ['database/schema'] } },
    reporting: { migrations: { paths: ['database/reporting'] } },
  },
})

export default dbConfig
`
      )
      await writeFile(join(f.root, '.env'), 'DB_CONNECTION=reporting\n')
      const configured = f.command({ namespace: 'support', guard: 'web' })
      await configure(configured as never)
      assert.equal(configured.exitCode, 0, configured.errors.join('\n'))
      const files = await readdir(join(f.root, 'database/reporting'))
      assert.lengthOf(
        files.filter((file) => /_create_masquerade_(modes|events)\.ts$/.test(file)),
        2
      )
    } finally {
      if (previousDbConnection === undefined) delete process.env.DB_CONNECTION
      else process.env.DB_CONNECTION = previousDbConnection
      await f.dispose()
    }
  })

  test('uses the literal DB_CONNECTION chosen by the dotenv parser', async ({ assert, fs }) => {
    const f = await configureFixture(fs, false)
    const previousDbConnection = process.env.DB_CONNECTION
    delete process.env.DB_CONNECTION
    try {
      await f.fs.create(
        'config/database.ts',
        `import env from '#start/env'
export default {
  connection: env.get('DB_CONNECTION', 'main'),
  connections: {
    main: { migrations: { paths: ['database/schema'] } },
    'diana-prince': { migrations: { paths: ['database/themyscira'] } },
  },
}`
      )
      await f.fs.create(
        '.env',
        'DESCRIPTION="first line\nDB_CONNECTION=ignored\nlast line"\nexport DB_CONNECTION="diana-prince"\n'
      )
      const command = f.command({ namespace: 'support', guard: 'web' })
      await configure(command as never)
      assert.equal(command.exitCode, 0)
      assert.lengthOf(await readdir(join(f.root, 'database/themyscira')), 2)
    } finally {
      if (previousDbConnection === undefined) delete process.env.DB_CONNECTION
      else process.env.DB_CONNECTION = previousDbConnection
      await f.dispose()
    }
  })

  for (const [description, databaseConfig] of [
    [
      'a later const declaration',
      `export default databaseConfig
const databaseConfig = {
  connection: 'main',
  connections: { main: { migrations: { paths: ['database/themyscira'] } } },
}`,
    ],
    [
      'a mutable binding',
      `let databaseConfig = {
  connection: 'main',
  connections: { main: { migrations: { paths: ['database/hells-kitchen'] } } },
}
export default databaseConfig`,
    ],
  ]) {
    test(`refuses a default database export using ${description} before generating files`, async ({
      assert,
      fs,
    }) => {
      const f = await configureFixture(fs, false)
      try {
        await f.fs.create('config/database.ts', databaseConfig)
        const command = f.command({ namespace: 'support', guard: 'web' })
        await assert.rejects(
          () => configure(command as never),
          /^Could not resolve the default export of config\/database\.ts\./
        )
        assert.isEmpty(await listScaffoldPaths(f.root))
        await assert.rejects(() => readdir(join(f.root, 'database')), /ENOENT/)
      } finally {
        await f.dispose()
      }
    })
  }

  test('refuses partly dynamic migration paths before generating any files', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs, false)
    try {
      await f.fs.create(
        'config/database.ts',
        `const hostPaths = ['database/themyscira']
export default {
  connection: 'main',
  connections: { main: { migrations: { paths: ['database/schema', ...hostPaths] } } },
}`
      )
      const command = f.command({ namespace: 'support', guard: 'web' })
      await assert.rejects(
        () => configure(command as never),
        /^Could not resolve migrations\.paths in config\/database\.ts\./
      )
      assert.isEmpty(await listScaffoldPaths(f.root))
    } finally {
      await f.dispose()
    }
  })

  test('prompts for missing values and rejects unsafe namespace before touching files', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const prompted = f.command({}, false, ['test_app', 'support-web'])
      await configure(prompted as never)
      assert.deepEqual(prompted.prompts, ['Masquerade namespace', 'Raw session guard name'])
      const promptedOutput = await readScaffold(f.root)
      assert.include(promptedOutput.config, 'namespace: "test_app"')
      assert.isTrue(
        prompted.messages.some((message) =>
          message.includes(
            'make "support-web_effective" the default: guards: { "support-web": rawGuard'
          )
        )
      )

      const before = await snapshot(f.root)
      const invalid = f.command({ namespace: '../unsafe', guard: 'web' })
      await configure(invalid as never)
      assert.equal(invalid.exitCode, 1)
      assert.isTrue(invalid.errors.some((message) => message.includes('Invalid namespace')))
      assert.deepEqual(await snapshot(f.root), before)
    } finally {
      await f.dispose()
    }
  })

  test('fails closed when Auth config or Lucid is unavailable', async ({ assert, fs }) => {
    const f = await configureFixture(fs)
    try {
      await rm(join(f.root, 'config/auth.ts'))
      const missingAuth = f.command({ namespace: 'support', guard: 'web' })
      await configure(missingAuth as never)
      assert.equal(missingAuth.exitCode, 1)
      assert.isTrue(
        missingAuth.errors.some((message) => message.includes('Configure @adonisjs/auth'))
      )

      await writeFile(join(f.root, 'config/auth.ts'), 'export default {}')
      const missingAssembler = f.command({ namespace: 'support', guard: 'web' })
      missingAssembler.app.import = async (specifier: string) => {
        if (specifier === '@adonisjs/assembler/code_transformer')
          throw Object.assign(new Error('missing assembler'), { code: 'ERR_MODULE_NOT_FOUND' })
        return {}
      }
      await configure(missingAssembler as never)
      assert.equal(missingAssembler.exitCode, 1)
      assert.isTrue(
        missingAssembler.errors.some((message) =>
          message.includes('pnpm add -D @adonisjs/assembler')
        )
      )
      assert.deepEqual(await listScaffoldPaths(f.root), [])

      const missingLucid = f.command({ namespace: 'support', guard: 'web' })
      missingLucid.app.import = async (specifier: string) => {
        if (specifier === '@adonisjs/assembler/code_transformer')
          return import('@adonisjs/assembler/code_transformer')
        throw Object.assign(new Error(`missing ${specifier}`), { code: 'ERR_MODULE_NOT_FOUND' })
      }
      await configure(missingLucid as never)
      assert.equal(missingLucid.exitCode, 1)
      assert.isTrue(
        missingLucid.errors.some((message) => message.includes('node ace add @adonisjs/lucid'))
      )
      assert.deepEqual(await listScaffoldPaths(f.root), [])
    } finally {
      await f.dispose()
    }
  })

  test('returns failure when native registration reports a codemod error', async ({
    assert,
    fs,
  }) => {
    const f = await configureFixture(fs)
    try {
      const failing = f.command({ namespace: 'support', guard: 'web' }, false, [], true)
      await configure(failing as never)
      assert.equal(failing.exitCode, 1)
      assert.isTrue(failing.errors.some((message) => message.includes('registration failed')))
    } finally {
      await f.dispose()
    }
  })
})

async function configureFixture(fs: FileSystem, boot = true) {
  await fs.mkdir('.', { recursive: true })
  const root = await mkdtemp(join(fs.basePath, 'host-'))
  const host = new FileSystem(root)
  await host.create('app/models/user.ts', 'export default class User {}')
  await host.create('config/auth.ts', 'export default {}')
  await host.create('start/kernel.ts', 'host kernel')
  await host.create('start/routes.ts', 'host routes')
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .create(pathToFileURL(root + '/'))
  const app = ignitor.createApp('web')
  await app.init()
  if (boot) await app.boot()
  app.import = async (specifier) => {
    if (specifier === '@adonisjs/lucid') return {}
    if (specifier === '@adonisjs/assembler/code_transformer')
      return import('@adonisjs/assembler/code_transformer')
    throw new Error(`Unexpected application import: ${specifier}`)
  }
  const registered: string[] = []
  function command(
    parsedFlags: Record<string, unknown>,
    force = false,
    answers: string[] = [],
    failRegistration = false
  ) {
    const messages: string[] = []
    const errors: string[] = []
    const warnings: string[] = []
    const prompts: string[] = []
    let answer = 0
    let onError: ((error: unknown) => void) | undefined
    const codemods = {
      overwriteExisting: false,
      on(_event: string, callback: (error: unknown) => void) {
        onError = callback
      },
      async makeUsingStub(stubRoot: string, stubPath: string, state: Record<string, unknown>) {
        const stubGenerator = await app.stubs.create()
        const stub = await stubGenerator.build(stubPath, { source: stubRoot })
        return stub.generate({ ...state, force: codemods.overwriteExisting })
      },
      async updateRcFile(
        callback: (rcFile: {
          addProvider(value: string): unknown
          addCommand(value: string): unknown
          addPreloadFile(value: string): unknown
        }) => void
      ) {
        callback({
          addProvider(value) {
            if (!registered.includes(value)) registered.push(value)
          },
          addCommand(value) {
            if (!registered.includes(value)) registered.push(value)
          },
          addPreloadFile(value) {
            if (!registered.includes(`preload:${value}`)) registered.push(`preload:${value}`)
          },
        })
        if (failRegistration) onError?.(new Error('fixture registration failure'))
      },
      async registerMiddleware(
        stack: string,
        entries: { path: string; position?: string; name?: string }[]
      ) {
        for (const entry of entries)
          registered.push(`${stack}:${entry.name ?? entry.position}:${entry.path}`)
      },
    }
    const configCommand = {
      app,
      parsedFlags,
      prompt: {
        async ask(question: string) {
          prompts.push(question)
          return answers[answer++]!
        },
      },
      logger: {
        info(message: string) {
          messages.push(message)
        },
        error(message: string) {
          errors.push(message)
        },
        warning(message: string) {
          warnings.push(message)
        },
      },
      exitCode: 0,
      force,
      stubsRoot,
      async createCodemods() {
        return codemods
      },
      messages,
      errors,
      warnings,
      prompts,
    }
    return configCommand
  }
  return {
    root,
    fs: host,
    app,
    command,
    registered,
    async dispose() {
      await app.terminate()
    },
  }
}

async function runCommand(
  f: Awaited<ReturnType<typeof configureFixture>>,
  flags: Record<string, unknown>,
  force = false
) {
  const command = f.command(flags, force)
  await configure(command as never)
  return command
}

async function listScaffoldPaths(root: string): Promise<string[]> {
  const files = [
    'app/services/masquerade_user_provider.ts',
    'config/masquerade.ts',
    'providers/masquerade_native_provider.ts',
    'app/middleware/masquerade_context_middleware.ts',
    'app/middleware/share_masquerade_status_middleware.ts',
    'resources/views/components/masquerade/banner.edge',
    'app/controllers/masquerade_form_controller.ts',
  ]
  const paths: string[] = []
  for (const file of files) {
    try {
      await readFile(join(root, file))
      paths.push(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  let migrations: string[]
  try {
    migrations = await readdir(join(root, 'database/migrations'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    migrations = []
  }
  paths.push(...migrations.map((file) => 'database/migrations/' + file))
  return paths
}

async function readScaffold(root: string) {
  const paths = await listScaffoldPaths(root)
  const read = async (file: string) => readFile(join(root, file), 'utf8')
  const migrationPath = paths.find((path) => path.endsWith('_create_masquerade_modes.ts'))
  const eventsPath = paths.find((path) => path.endsWith('_create_masquerade_events.ts'))
  if (!migrationPath || !eventsPath) throw new Error('Configure did not generate both migrations')
  return {
    config: await read('config/masquerade.ts'),
    userProvider: await read('app/services/masquerade_user_provider.ts'),
    nativeProvider: await read('providers/masquerade_native_provider.ts'),
    statusMiddleware: paths.includes('app/middleware/share_masquerade_status_middleware.ts')
      ? await read('app/middleware/share_masquerade_status_middleware.ts')
      : undefined,
    banner: paths.includes('resources/views/components/masquerade/banner.edge')
      ? await read('resources/views/components/masquerade/banner.edge')
      : undefined,
    formController: paths.includes('app/controllers/masquerade_form_controller.ts')
      ? await read('app/controllers/masquerade_form_controller.ts')
      : undefined,
    migration: await read(migrationPath),
    eventsMigration: await read(eventsPath),
  }
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const paths = await listScaffoldPaths(root)
  return Object.fromEntries(
    await Promise.all(paths.map(async (path) => [path, await readFile(join(root, path), 'utf8')]))
  )
}
