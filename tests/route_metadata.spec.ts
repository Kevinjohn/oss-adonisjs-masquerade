import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { Container } from '@adonisjs/core/container'
import { sensitive, allowMutation } from '../src/integration/route_marker_factories.ts'
import { routeMarkers } from '../src/integration/route_markers.ts'
import { selectRouteGuard } from '../src/integration/route_guard_selection.ts'
import MasqueradeRouteMarkerMiddleware from '../src/http/route_marker_middleware.ts'

const middleware = (name: string, args?: unknown[]) => ({ name, args })
const ctx = (routeMiddleware: unknown[] | undefined) => ({
  route: routeMiddleware ? { middleware: { all: () => new Set(routeMiddleware) } } : undefined,
})
const select = (route: ReturnType<typeof ctx>['route'], defaultGuard = 'web_effective') =>
  selectRouteGuard({
    route,
    defaultGuard,
    effectiveRawGuards: { web_effective: 'web' },
    registeredRawGuards: ['web', 'default'],
    primaryRawGuard: 'web',
  })

test.group('masquerade route metadata', () => {
  test('classifies business routes from their matched auth guard metadata', ({ assert }) => {
    assert.deepEqual(select(ctx([middleware('auth', [{ guards: ['web_effective'] }])]).route), {
      kind: 'effective',
      raw: 'web',
    })
    assert.deepEqual(select(ctx([middleware('auth', [{ guards: ['web'] }])]).route), {
      kind: 'raw',
      raw: 'web',
    })
    assert.deepEqual(select(ctx([middleware('auth')]).route), { kind: 'effective', raw: 'web' })
    assert.deepEqual(select(ctx([middleware('auth', [{ guards: ['default'] }])]).route), {
      kind: 'raw',
      raw: 'default',
    })
    assert.deepEqual(select(ctx(undefined).route), { kind: 'none', raw: 'web' })
  })

  test('exposes route and group markers as middleware visible in the matched route', ({
    assert,
  }) => {
    const sensitiveMarker = sensitive()
    const mutationMarker = allowMutation()
    assert.equal(routeMarkers(ctx([sensitiveMarker, mutationMarker])), 'sensitive')
    assert.equal(routeMarkers(ctx([mutationMarker, sensitiveMarker])), 'sensitive')
    assert.equal(routeMarkers(ctx([mutationMarker])), 'allow_mutation')
    assert.equal(routeMarkers(ctx([])), 'default')
  })

  test('builds markers as references to the named marker middleware class', async ({ assert }) => {
    for (const [marker, build] of [
      ['sensitive', sensitive],
      ['allowMutation', allowMutation],
    ] as const) {
      const reference = build()
      assert.equal(typeof reference, 'object')
      assert.equal(reference.name, 'masquerade')
      assert.strictEqual(reference.reference, MasqueradeRouteMarkerMiddleware)
      assert.deepEqual(reference.args, { marker })
      // The router calls `handle(resolver, ctx, next, args)`; no kernel registration is needed.
      const next = async () => 'next'
      assert.equal(
        await reference.handle(
          new Container().createResolver(),
          ctx([reference]) as never,
          next,
          reference.args
        ),
        'next'
      )
    }
  })

  test('reads the named masquerade marker middleware and ignores other names and options', ({
    assert,
  }) => {
    assert.equal(
      routeMarkers(ctx([middleware('masquerade', [{ marker: 'sensitive' }])])),
      'sensitive'
    )
    assert.equal(
      routeMarkers(ctx([middleware('masquerade', [{ marker: 'allowMutation' }])])),
      'allow_mutation'
    )
    for (const entry of [
      middleware('marker', [{ marker: 'sensitive' }]),
      middleware('masquerade', [{ marker: 'other' }]),
      middleware('masquerade'),
    ])
      assert.equal(routeMarkers(ctx([entry])), 'default')
  })

  test('reads marker and guard options from a real AdonisJS router route', async ({ assert }) => {
    class AuthMiddleware {
      async handle(_ctx: unknown, next: () => Promise<unknown>, _options?: { guards: string[] }) {
        await next()
      }
    }
    const app = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .create(new URL('../', import.meta.url))
      .createApp('web')
    await app.init()
    await app.boot()
    try {
      const router = await app.container.make('router')
      const named = router.named({
        auth: async () => ({ default: AuthMiddleware }),
        masquerade: () => import('../src/route_marker_middleware/main.ts'),
      })
      const route = router
        .get('/real-business-route', async () => {})
        .middleware([named.auth({ guards: ['web_effective'] }), sensitive(), allowMutation()])
        .toJSON()

      const context = { route } as never
      assert.deepEqual(select(route), { kind: 'effective', raw: 'web' })
      assert.equal(routeMarkers(context), 'sensitive')
      const namedRoute = router
        .get('/named-marker-route', async () => {})
        .use(named.masquerade({ marker: 'sensitive' }))
        .toJSON()
      assert.equal(routeMarkers({ route: namedRoute }), 'sensitive')
    } finally {
      await app.terminate()
    }
  })
})
