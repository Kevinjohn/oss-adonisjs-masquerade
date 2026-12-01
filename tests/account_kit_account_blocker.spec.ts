import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { rejects } from 'node:assert/strict'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import AccountKitBlocker from '../src/account_kit/managed_blocker_middleware.ts'
import AccountKitAccountBlocker from '../src/account_kit/account_blocker_middleware.ts'
import { errors } from '../index.ts'
import { checkActiveMode } from '../src/active_mode.ts'
import { fixture } from './helpers/core.ts'

async function host() {
  const f = fixture()
  const service = await f.create()
  const calls = { reads: 0, next: 0, authenticated: true, guardFailure: false }
  const ctx = {
    route: { name: 'host.account.password' },
    auth: {
      use(name: string) {
        if (name !== 'raw' || calls.guardFailure) throw new Error('raw guard unavailable')
        return {
          user: f.users.get('a'),
          check: async () => calls.authenticated,
          authenticate: async () => {
            throw new Error('must not require the Masquerade ability or Account Kit current')
          },
        }
      },
    },
    containerResolver: {
      async make(key: unknown) {
        if (key === 'router')
          return {
            toJSON: () => ({
              root: [
                {
                  name: 'accountKit.account.credential.revoke',
                  methods: ['POST'],
                  pattern: '/revoke',
                },
                { name: 'accountKit.auth.csrf', methods: ['POST'], pattern: '/csrf' },
              ],
            }),
          }
        if (key === 'account_kit.managed_routes')
          return {
            registration: () => ({
              routes: [
                { name: 'account.credential.revoke', method: 'POST', path: '/revoke' },
                { name: 'auth.csrf', method: 'POST', path: '/csrf' },
              ],
            }),
          }
        if (key === NativeAdapter)
          return {
            authority: {
              namespace: f.owner.namespace,
              incarnation: (user: { incarnation: string }) => user.incarnation,
            },
            managedGuard: { name: 'raw' },
            provider: {
              createUserForGuard: async (user: { id: string }) => ({ getId: () => user.id }),
            },
          }
        if (key === 'masquerade.runtime')
          return {
            activeMode: async (owner: typeof f.owner) => {
              calls.reads++
              return (
                service as typeof service & {
                  [checkActiveMode](key: typeof f.owner): Promise<boolean>
                }
              )[checkActiveMode](owner)
            },
          }
        throw new Error(`unexpected binding: ${key}`)
      },
    },
  } as unknown as HttpContext
  const next = async () => {
    calls.next++
    return 'handled'
  }
  const request = () => new AccountKitAccountBlocker().handle(ctx, next)
  return { ...f, service, calls, ctx, next, request }
}

test.group('Account Kit host account blocker', () => {
  for (const access of ['view', 'edit'] as const)
    test(`blocks an active ${access} mode by the raw actor without admission or context`, async ({
      assert,
    }) => {
      const h = await host()
      await h.start(h.service, {}, access)
      const before = await h.store.read(h.owner)
      const events = [...h.store.events]
      // A native account route does not evaluate application masquerade policy.
      h.state.permissionsThrows = true
      // Host routes need neither a name nor an effective guard to opt in.
      h.ctx.route = undefined
      await rejects(h.request, (error: unknown) => {
        assert.instanceOf(error, errors.E_MASQUERADE_ACTION_BLOCKED)
        const blocked = error as InstanceType<typeof errors.E_MASQUERADE_ACTION_BLOCKED>
        assert.equal(blocked.code, 'E_MASQUERADE_ACTION_BLOCKED')
        assert.equal(blocked.status, 403)
        assert.equal(blocked.blockedBy, 'sensitive')
        return true
      })
      assert.equal(h.calls.next, 0)
      assert.deepEqual(await h.store.read(h.owner), before)
      assert.deepEqual(h.store.events, events)
    })

  test('allows absent, idle and expired modes without changing the row', async ({ assert }) => {
    const h = await host()
    assert.equal(await h.request(), 'handled')
    const started = await h.start(h.service)
    await h.service.stop({}, { expectedContext: started.contextToken })
    assert.equal(await h.request(), 'handled')
    await h.start(h.service)
    const before = await h.store.read(h.owner)
    h.state.now = Date.parse(before!.expiresAt!)
    assert.equal(await h.request(), 'handled')
    assert.deepEqual(await h.store.read(h.owner), before)
    assert.equal(h.calls.reads, 3)
    assert.equal(h.calls.next, 3)
  })

  test('preserves unauthenticated proof flows without a mode read', async ({ assert }) => {
    const h = await host()
    await h.start(h.service)
    h.calls.authenticated = false
    assert.equal(await h.request(), 'handled')
    assert.equal(h.calls.reads, 0)
    assert.equal(h.calls.next, 1)
  })

  test('leaves unselected host routes, stop, logout and CSRF exempt from the global blocker', async ({
    assert,
  }) => {
    const h = await host()
    await h.start(h.service)
    h.calls.guardFailure = true
    for (const name of [
      'host.account.password',
      'masquerade.stop',
      'host.logout',
      'host.csrf',
      'accountKit.account.credential.revoke',
      'accountKit.auth.csrf',
    ]) {
      h.ctx.route = { name } as HttpContext['route']
      assert.equal(await new AccountKitBlocker().handle(h.ctx, h.next), 'handled')
    }
    assert.equal(h.calls.reads, 0)
    assert.equal(h.calls.next, 6)
  })

  test('fails closed on raw guard, account inspection and store failures', async ({ assert }) => {
    for (const failure of ['guard', 'inspection', 'store'] as const) {
      const h = await host()
      await h.start(h.service)
      h.calls.guardFailure = failure === 'guard'
      h.state.inspectThrows = failure === 'inspection'
      if (failure === 'store')
        h.store.read = async () => {
          throw new Error('store down')
        }
      await rejects(h.request, (error: unknown) => {
        assert.instanceOf(error, errors.E_MASQUERADE_UNAVAILABLE)
        const unavailable = error as InstanceType<typeof errors.E_MASQUERADE_UNAVAILABLE>
        assert.equal(unavailable.code, 'E_MASQUERADE_UNAVAILABLE')
        assert.equal(unavailable.status, 503)
        return true
      })
      assert.equal(h.calls.next, 0)
    }
  })

  test('validates changed registration contents on managed and exempt routes', async ({
    assert,
  }) => {
    const h = await host()
    const make = h.ctx.containerResolver.make
    const managedRoutes = [
      { name: 'account.password.change', method: 'PATCH', path: '/password' },
      { name: 'auth.csrf', method: 'POST', path: '/csrf' },
    ]
    const mounted = {
      root: managedRoutes.map(({ name, method, path }) => ({
        name: `accountKit.${name}`,
        methods: [method],
        pattern: path,
      })),
    }
    const router = { toJSON: () => mounted }
    const registration = { routes: managedRoutes }
    h.ctx.containerResolver.make = (async (key: unknown) => {
      if (key === 'router') return router
      if (key === 'account_kit.managed_routes') return { registration: () => registration }
      return make(key as never)
    }) as typeof make

    for (const route of managedRoutes) {
      h.ctx.route = { name: `accountKit.${route.name}` } as HttpContext['route']
      const request = () => new AccountKitBlocker().handle(h.ctx, h.next)
      assert.equal(await request(), 'handled')
      const method = route.method
      route.method = 'DELETE'
      await rejects(request, { code: 'E_MASQUERADE_UNAVAILABLE', status: 503 })
      route.method = method
      assert.equal(await request(), 'handled')
    }
    assert.equal(h.calls.next, 4)
    assert.equal(h.calls.reads, 2)
  })
})
