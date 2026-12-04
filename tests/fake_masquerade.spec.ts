import { IgnitorFactory } from '@adonisjs/core/factories'
import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import { MasqueradeController, masqueradeAudit, masqueradeEdge } from '../src/http/main.ts'
import { fakeMasquerade } from '../src/testing/main.ts'
import type { ModeView, RequestAdmission, ResolvedContext } from '../src/types.ts'
import { nativeRuntimeFixture } from './helpers/native_runtime.ts'
import { sqlFixture } from './helpers/sql_store.ts'
import type { GuardContract } from '@adonisjs/auth/types'
import { contextEnforcement } from '../src/integration/context_enforcement.ts'

async function createContext(
  app: Awaited<ReturnType<typeof nativeRuntimeFixture>>['app'],
  route?: unknown
) {
  const ctx = new HttpContextFactory().create()
  const auth = await app.container.make('auth.manager')
  ctx.auth = auth.createAuthenticator(ctx) as never
  ctx.containerResolver = app.container.createResolver()
  if (route) ctx.route = route as never
  return ctx
}

const fakeActiveView: ModeView = Object.freeze({
  isMasquerading: true,
  contextToken: 'fake-context-token',
  targetId: 'fake-target',
  access: 'view',
  startedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2026-01-01T00:15:00.000Z',
})

const fakeResolvedContext: ResolvedContext = Object.freeze({
  namespace: 'test',
  actorId: 'a',
  actorIncarnation: 'inc-a',
  effectiveId: 'fake-target',
  effectiveIncarnation: 'inc-fake',
  contextToken: 'fake-context-token',
  isMasquerading: true,
  modeId: 'mode-fake',
  access: 'view',
})

function fakeAdmission(context: ResolvedContext): RequestAdmission<unknown> {
  return {
    actor: { id: context.actorId, incarnation: context.actorIncarnation, user: { id: 'a' } },
    context,
    view: fakeActiveView,
    effective: {
      id: context.effectiveId,
      incarnation: context.effectiveIncarnation,
      user: { id: context.effectiveId },
    },
  }
}

test.group('fakeMasquerade', (group) => {
  group.each.setup(() => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'test'
    return () => {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })

  test('scopes overrides with using and restores the real service on block exit', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const ctx = await createContext(f.app)

      const before = await runtime.service.status(ctx)
      assert.isFalse(before.isMasquerading)

      {
        using fake = await fakeMasquerade(f.app, {
          status: async () => fakeActiveView,
        })
        assert.isFunction(fake.restore)
        const during = await runtime.service.status(ctx)
        assert.deepEqual(during, fakeActiveView)
      }

      const after = await runtime.service.status(ctx)
      assert.isFalse(after.isMasquerading)
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('restores the real service when the using block throws', async ({ assert }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const ctx = await createContext(f.app)

      await assert.rejects(async () => {
        using fake = await fakeMasquerade(f.app, {
          status: async () => fakeActiveView,
        })
        void fake
        assert.deepEqual(await runtime.service.status(ctx), fakeActiveView)
        throw new Error('boom')
      }, 'boom')

      const after = await runtime.service.status(ctx)
      assert.isFalse(after.isMasquerading)
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('restore() is idempotent and does not disturb a later fake', async ({ assert }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const ctx = await createContext(f.app)

      const first = await fakeMasquerade(f.app, {
        status: async () => fakeActiveView,
      })
      first.restore()

      const second = await fakeMasquerade(f.app, {
        status: async () => ({
          ...fakeActiveView,
          targetId: 'second-target',
        }),
      })
      try {
        // Calling restore() on the already-restored first handle must not clear the second fake.
        first.restore()
        const during = await runtime.service.status(ctx)
        assert.isTrue(during.isMasquerading)
        if (during.isMasquerading) assert.equal(during.targetId, 'second-target')
      } finally {
        second.restore()
      }

      const after = await runtime.service.status(ctx)
      assert.isFalse(after.isMasquerading)
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('throws RuntimeException when installing a second fake on the same application', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()
      using first = await fakeMasquerade(f.app, {
        status: async () => fakeActiveView,
      })
      void first

      let caught: unknown
      try {
        await fakeMasquerade(f.app, { status: async () => fakeActiveView })
      } catch (error) {
        caught = error
      }
      assert.instanceOf(caught, RuntimeException)
      assert.equal(
        (caught as Error).message,
        'Masquerade already has an active test fake for this application'
      )
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('throws RuntimeException when MasqueradeProvider is not registered', async ({ assert }) => {
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .create(new URL('../', import.meta.url))
    const app = ignitor.createApp('web')
    await app.init()
    await app.boot()
    try {
      let caught: unknown
      try {
        await fakeMasquerade(app, { status: async () => fakeActiveView })
      } catch (error) {
        caught = error
      }
      assert.instanceOf(caught, RuntimeException)
      assert.equal(
        (caught as Error).message,
        'Register the Masquerade provider before installing a test fake'
      )
    } finally {
      await app.terminate()
    }
  })

  test('isolates active fakes across separate applications', async ({ assert }) => {
    const sqlA = await sqlFixture()
    const sqlB = await sqlFixture()
    const appA = await nativeRuntimeFixture({ store: sqlA.store })
    const appB = await nativeRuntimeFixture({ store: sqlB.store })
    try {
      await appA.app.boot()
      await appB.app.boot()
      const runtimeA = await appA.app.container.make('masquerade.runtime')
      const runtimeB = await appB.app.container.make('masquerade.runtime')
      const ctxA = await createContext(appA.app)
      const ctxB = await createContext(appB.app)

      using fakeA = await fakeMasquerade(appA.app, {
        status: async () => fakeActiveView,
      })
      void fakeA

      assert.deepEqual(await runtimeA.service.status(ctxA), fakeActiveView)
      const statusB = await runtimeB.service.status(ctxB)
      assert.isFalse(statusB.isMasquerading)
    } finally {
      await appA.app.terminate()
      await appB.app.terminate()
      await sqlA.cleanup()
      await sqlB.cleanup()
    }
  })

  test('keeps unoverridden methods with private fields working through the proxy', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const ctx = await createContext(f.app)

      const idle = await runtime.service.status(ctx)

      using fake = await fakeMasquerade(f.app, {
        status: async () => fakeActiveView,
      })
      void fake

      // Overridden method returns the fake.
      assert.deepEqual(await runtime.service.status(ctx), fakeActiveView)

      // Unoverridden methods on CoreService use #private fields and still work.
      const started = await runtime.service.start(ctx, {
        targetId: 'b',
        reason: 'proxy private field check',
        expectedContext: idle.contextToken,
      })
      assert.isTrue(started.isMasquerading)

      const resolveCtx = await createContext(f.app)
      const resolved = await runtime.service.resolve(resolveCtx)
      assert.isTrue(resolved.isMasquerading)
      assert.equal(resolved.effectiveId, 'b')

      const view = await runtime.service.resolveView(resolveCtx)
      assert.isTrue(view.isMasquerading)

      // Internal runtime methods using symbol-keyed private-field methods also keep working.
      const actor = await runtime.actor(ctx)
      assert.equal(actor.id, 'a')
      const hasActive = await runtime.activeMode({
        namespace: 'test',
        actorId: actor.id,
        actorIncarnation: actor.incarnation,
      })
      assert.isTrue(hasActive)

      const stopped = await runtime.service.stop(ctx, { expectedContext: started.contextToken })
      assert.isFalse(stopped.isMasquerading)
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('runtime symbol methods and admission projections use scoped fake overrides before restoring', async ({
    assert,
  }) => {
    const f = await nativeRuntimeFixture()
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const ctx = await createContext(f.app)
      const operator = { id: 'diana-prince', incarnation: 'amazon', user: { name: 'Diana Prince' } }
      const effective = { id: 'bruce-wayne', incarnation: 'gotham', user: { name: 'Bruce Wayne' } }
      const admission = {
        actor: operator,
        context: {
          ...fakeResolvedContext,
          actorId: operator.id,
          actorIncarnation: operator.incarnation,
          effectiveId: effective.id,
          effectiveIncarnation: effective.incarnation,
        },
        view: { ...fakeActiveView, targetId: effective.id },
        effective,
      }
      let reads = 0
      const read = f.store.read.bind(f.store)
      f.store.read = async (owner) => {
        reads++
        return read(owner)
      }
      {
        using fake = await fakeMasquerade(f.app, {
          admit: async () => admission,
          actor: async () => ({ id: operator.id, incarnation: operator.incarnation }),
          activeMode: async () => true,
        })
        void fake
        assert.strictEqual(await runtime.admit(ctx), admission)
        assert.strictEqual(await runtime.service.resolve(ctx), admission.context)
        assert.strictEqual(await runtime.service.resolveView(ctx), admission.view)
        assert.deepEqual(await runtime.actor(ctx), {
          id: operator.id,
          incarnation: operator.incarnation,
        })
        assert.isTrue(await runtime.activeMode(f.owner))
        assert.equal(reads, 0)
      }
      const admitted = await runtime.admit(ctx)
      assert.isFalse(admitted.context.isMasquerading)
      assert.equal(admitted.actor.id, 'a')
      assert.isFalse(await runtime.activeMode(f.owner))
      const actor = await runtime.actor(ctx)
      assert.equal(actor.id, 'a')
      assert.equal(reads, 2)
    } finally {
      await f.app.terminate()
    }
  })

  test('refuses to install test fakes for a production application', async ({ assert }) => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const f = await nativeRuntimeFixture()
      try {
        await f.app.boot()
        assert.equal(f.app.nodeEnvironment, 'production')
        await assert.rejects(
          () => fakeMasquerade(f.app, { status: async () => fakeActiveView }),
          RuntimeException,
          'Masquerade test fakes require the test environment'
        )
      } finally {
        await f.app.terminate()
      }
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })

  test('reaches MasqueradeController, audit fields, edge share, and pre-resolution installs', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    const f = await nativeRuntimeFixture({ store: sql.store })
    try {
      await f.app.boot()

      // Install BEFORE masquerade.runtime is first resolved.
      const overrides: {
        status?: () => Promise<ModeView>
        admit?: () => Promise<RequestAdmission<unknown>>
        start?: undefined
      } = {
        status: async () => fakeActiveView,
        admit: async () => fakeAdmission(fakeResolvedContext),
        start: undefined,
      }
      using fake = await fakeMasquerade(f.app, overrides)
      void fake
      // Mutating the caller's object must not affect the installed fake.
      overrides.status = async () => ({ isMasquerading: false, contextToken: 'mutated' })

      const runtime = await f.app.container.make('masquerade.runtime')
      const rawRoute = {
        middleware: { all: () => [{ name: 'auth', args: [{ guards: ['web'] }] }] },
      }
      const ctx = await createContext(f.app, rawRoute)

      // Controller sees the active fake through resolveRuntime(ctx).
      const controller = new MasqueradeController()
      await controller.status(ctx)
      assert.deepEqual(ctx.response.getBody(), fakeActiveView)

      // Edge's banner uses the fake's persisted recovery token and suppresses its expired mode.
      let shared: Record<string, unknown> | undefined
      const edgeCtx = await createContext(f.app, rawRoute)
      ;(edgeCtx as unknown as { view: { share: (v: Record<string, unknown>) => void } }).view = {
        share(values) {
          shared = values
        },
      }
      await masqueradeEdge.share(edgeCtx)
      assert.deepEqual(shared?.masquerade, {
        isMasquerading: false,
        contextToken: fakeActiveView.contextToken,
      })

      // masqueradeAudit.fields sees the active fake on effective routes.
      const auditCtx = await createContext(f.app, {
        middleware: { all: () => [{ name: 'auth', args: [{ guards: ['web_effective'] }] }] },
      })
      const fields = await masqueradeAudit.fields(auditCtx)
      assert.equal(fields.modeId, 'mode-fake')
      assert.equal(fields.effectiveId, 'fake-target')

      // An explicit undefined override falls back to the real method instead of throwing.
      assert.isFunction(runtime.service.start)
    } finally {
      await f.app.terminate()
      await sql.cleanup()
    }
  })

  test('an admit fake drives effective routes and transaction checks', async ({ assert }) => {
    const f = await nativeRuntimeFixture()
    try {
      await f.app.boot()
      const runtime = await f.app.container.make('masquerade.runtime')
      const effectiveRoute = {
        middleware: { all: () => [{ name: 'auth', args: [{ guards: ['web_effective'] }] }] },
      }
      let context: ResolvedContext = { ...fakeResolvedContext, access: 'edit' }
      using fake = await fakeMasquerade(f.app, { admit: async () => fakeAdmission(context) })
      void fake

      // The fake never authenticates the raw guard; the facade does, as loginAs would allow.
      const ctx = await createContext(f.app, effectiveRoute)
      contextEnforcement.markContextEnforced(ctx)
      const auth = ctx.auth as unknown as { use(name: string): GuardContract<unknown> }
      assert.deepEqual(await auth.use('web_effective').authenticate(), { id: 'fake-target' })
      assert.isTrue(auth.use('web').isAuthenticated)

      await runtime.service.assertActiveInTransaction(ctx, {})
      context = { ...fakeResolvedContext, access: 'view' }
      await assert.rejects(
        () => runtime.service.assertActiveInTransaction(ctx, {}),
        'Action is blocked while masquerading'
      )
      context = { ...fakeResolvedContext, isMasquerading: false } as unknown as ResolvedContext
      await assert.rejects(
        () => runtime.service.assertActiveInTransaction(ctx, {}),
        'Masquerade context changed'
      )
    } finally {
      await f.app.terminate()
    }
  })

  test('a resolve or resolveView fake without admit is refused at install', async ({ assert }) => {
    const f = await nativeRuntimeFixture()
    try {
      await f.app.boot()
      for (const overrides of [
        { resolve: async () => fakeResolvedContext },
        { resolveView: async () => fakeActiveView },
      ])
        await assert.rejects(
          () => fakeMasquerade(f.app, overrides),
          RuntimeException,
          'Override admit in a Masquerade test fake; resolve and resolveView derive from it'
        )
      using fake = await fakeMasquerade(f.app, {
        admit: async () => fakeAdmission(fakeResolvedContext),
        resolve: async () => fakeResolvedContext,
      })
      void fake
    } finally {
      await f.app.terminate()
    }
  })
})
