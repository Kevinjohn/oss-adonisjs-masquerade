import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { errors as authErrors } from '@adonisjs/auth'
import { fixture } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'
import { contextField, masqueradeEdge } from '../src/http/edge.ts'

test.group('masquerade HTTP boundary', () => {
  test('renders an escaped hidden context field from a safe view', ({ assert }) => {
    assert.equal(
      contextField({ isMasquerading: false, contextToken: '0.' + 'a'.repeat(64) }),
      `<input type="hidden" name="_masqueradeContext" value="0.${'a'.repeat(64)}">`
    )
  })

  test('escapes every attribute metacharacter in the hidden context field', ({ assert }) => {
    assert.equal(
      contextField({ isMasquerading: false, contextToken: `"'<&>` }),
      '<input type="hidden" name="_masqueradeContext" value="&quot;&#39;&lt;&amp;&gt;">'
    )
  })

  test('shares Edge state from the memoized admission snapshot without rereading storage', async ({
    assert,
  }) => {
    const f = fixture()
    let reads = 0
    const read = f.store.read.bind(f.store)
    f.store.read = async (owner) => {
      reads++
      return read(owner)
    }
    const { ctx, responseState } = requestContext(f, { method: 'GET' })
    let shared: Record<string, unknown> | undefined
    ;(ctx as { view: { share(value: Record<string, unknown>): void } }).view = {
      share: (value) => {
        shared = value
      },
    }
    const mode = await masqueradeEdge.share(ctx)
    assert.equal(reads, 1)
    assert.deepEqual(shared?.masquerade, mode)
    const renderField = shared?.masqueradeContextField
    assert.isFunction(renderField)
    assert.equal((renderField as () => string)(), contextField(mode))
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(await masqueradeEdge.share(ctx), mode)
    assert.equal(reads, 1)
  })

  test('shares read-only status on a raw route without admitting or invalidating the mode', async ({
    assert,
  }) => {
    const f = fixture()
    const { ctx, responseState } = requestContext(f, {
      method: 'GET',
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })
    await f.start(await f.create(), ctx)
    const before = await f.store.read(f.owner)
    f.users.get('b')!.stamp = 'changed'
    const mode = await masqueradeEdge.share(ctx)
    assert.isTrue(mode.isMasquerading)
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
  })

  test('shares owner status on an unclassified page with private headers and no admission', async ({
    assert,
  }) => {
    const f = fixture()
    const { ctx, responseState } = requestContext(f, { method: 'GET', routeMiddleware: [] })
    await f.start(await f.create(), ctx)
    const before = await f.store.read(f.owner)
    const policyCalls = f.state.permissionsCount

    const mode = await masqueradeEdge.share(ctx)

    assert.isTrue(mode.isMasquerading)
    if (mode.isMasquerading) assert.equal(mode.targetId, 'b')
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.equal(f.state.permissionsCount, policyCalls)
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
  })

  test('shares an expired raw row as idle without changing its recovery token', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const active = await f.start(service)
    assert.isTrue(active.isMasquerading)
    if (!active.isMasquerading) return
    f.state.now = Date.parse(active.expiresAt)
    const before = await f.store.read(f.owner)
    const { ctx, responseState } = requestContext(f, {
      method: 'GET',
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })

    const shared = await masqueradeEdge.share(ctx)
    assert.deepEqual(shared, { isMasquerading: false, contextToken: active.contextToken })
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.lengthOf(f.store.events, 1)
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
  })

  test('passes a fake status view through unchanged without rechecking expiry against Date.now', async ({
    assert,
  }) => {
    const f = fixture()
    const fakeView = {
      isMasquerading: true as const,
      contextToken: '1.' + 'a'.repeat(64),
      targetId: 'b',
      access: 'view' as const,
      startedAt: '2020-01-01T00:00:00.000Z',
      expiresAt: '2020-01-01T00:15:00.000Z',
    }
    const { ctx, responseState } = requestContext(f, {
      method: 'GET',
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })
    const originalMake = (ctx as { containerResolver: { make: () => Promise<any> } })
      .containerResolver.make
    ;(ctx as { containerResolver: { make: () => Promise<any> } }).containerResolver.make =
      async () => {
        const runtime = await originalMake()
        return {
          ...runtime,
          service: { ...runtime.service, status: async () => fakeView },
        }
      }

    const shared = await masqueradeEdge.share(ctx)
    assert.deepEqual(shared, fakeView)
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
  })

  test('effective-only sharing leaves native unauthenticated responses to the host', async ({
    assert,
  }) => {
    const f = fixture()
    const { ctx, responseState } = requestContext(f, {
      method: 'GET',
      admit: async () => {
        throw new authErrors.E_UNAUTHORIZED_ACCESS('Peter Parker is signed out', {
          guardDriverName: 'session',
        })
      },
    })
    assert.isUndefined(await masqueradeEdge.shareEffective(ctx))
    assert.isEmpty(responseState.headers)
    assert.equal(f.state.authenticateCount, 0)
  })

  test('does not set cache headers when reading status fails', async ({ assert }) => {
    const f = fixture()
    const { ctx, responseState } = requestContext(f, { method: 'GET', routeMiddleware: [] })
    f.store.read = async () => {
      throw new Error('store unavailable')
    }

    await assert.rejects(() => masqueradeEdge.share(ctx), errors.E_MASQUERADE_STORE_UNAVAILABLE)
    assert.isEmpty(responseState.headers)
  })
})
