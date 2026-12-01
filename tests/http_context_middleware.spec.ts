import { isMasqueradeRequestError } from '../src/http/main.ts'
// masqueradeContext at the HTTP boundary: guard checks, context tokens and the view/edit rule.
// Admission values go to request_admission.spec.ts, route markers to route_metadata.spec.ts.
// Fixtures: fixture() in tests/helpers/core.ts, requestContext() in tests/helpers/http_context.ts.
import { test } from '@japa/runner'
import { handleWithDefaultExceptionHandler } from './helpers/exception_handler.ts'
import { fixture } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'
import { errors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'
import MasqueradeRouteMarkerMiddleware from '../src/http/route_marker_middleware.ts'
import { EffectiveSessionGuard } from '../src/auth/effective_session_guard.ts'
import { allowMutation, sensitive } from '../src/integration/route_metadata.ts'
import { errors as masqueradeErrors } from '../index.ts'
import type { RequestAdmission } from '../src/types.ts'
import type { MasqueradeBlockedBy } from '../index.ts'

test.group('masquerade HTTP boundary', () => {
  test('rejects mixed native-effective and other guards before authentication or downstream fallback', async ({
    assert,
  }) => {
    for (const guards of [
      ['api', 'web_effective'],
      ['web_effective', 'api'],
      ['web_effective', 'default'],
    ]) {
      for (const missingNativeCredential of [false, true]) {
        const f = fixture()
        const service = await f.create()
        const mode = await service.status({})
        if (missingNativeCredential)
          f.dependencies.authenticateActor = async () => {
            throw new errors.E_UNAUTHORIZED_ACCESS('Native session missing', {
              guardDriverName: 'session',
            })
          }
        const before = f.state.authenticateCount
        const { ctx, responseState } = requestContext(f, {
          body: { _masqueradeContext: mode.contextToken },
          routeMiddleware: [{ name: 'auth', args: { guards } }],
        })
        let downstreamCalls = 0
        await handleWithDefaultExceptionHandler(ctx, () =>
          new MasqueradeContextMiddleware().handle(ctx, async () => {
            downstreamCalls++
          })
        )
        assert.equal(responseState.status, 503)
        assert.equal(downstreamCalls, 0)
        assert.equal(f.state.authenticateCount, before)
      }
    }
  })

  test('defers native authentication rendering to named auth without retrying downstream errors', async ({
    assert,
  }) => {
    const f = fixture()
    f.dependencies.authenticateActor = async () => {
      throw new errors.E_UNAUTHORIZED_ACCESS('Raw session missing', { guardDriverName: 'session' })
    }
    let reads = 0
    f.store.read = async () => {
      reads++
      return null
    }
    const { ctx, responseState } = requestContext(f, { method: 'GET' })
    let downstreamCalls = 0
    await assert.rejects(
      () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {
          downstreamCalls++
          throw new errors.E_UNAUTHORIZED_ACCESS('Named auth chooses rendering', {
            guardDriverName: 'session',
          })
        }),
      'Named auth chooses rendering'
    )
    assert.equal(downstreamCalls, 1)
    assert.equal(reads, 0)
    assert.equal(responseState.headers.get('cache-control'), 'no-store')
  })

  test('requires context on idle unsafe routes in report mode and ignores query state', async ({
    assert,
  }) => {
    const f = fixture()
    f.config.contextEnforcement = 'report'
    const { ctx, warnings } = requestContext(f, { body: {} })
    let continued = false
    await new MasqueradeContextMiddleware().handle(ctx, async () => {
      continued = true
    })
    assert.isTrue(continued)
    assert.equal((warnings[0] as { code: string }).code, 'E_MASQUERADE_CONTEXT_REQUIRED')
  })

  test('treats a current header with a different form token as stale context', async ({
    assert,
  }) => {
    for (const enforcement of ['report', 'enforce'] as const) {
      const f = fixture()
      f.config.contextEnforcement = enforcement
      const service = await f.create()
      const mode = await service.status({})
      // The header alone is current, so only the disagreement can fail this request.
      const { ctx, warnings, responseState } = requestContext(f, {
        body: { _masqueradeContext: `1.${'a'.repeat(32)}` },
        header: mode.contextToken,
      })
      let continued = false
      await handleWithDefaultExceptionHandler(ctx, () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {
          continued = true
        })
      )
      if (enforcement === 'report') {
        assert.isTrue(continued)
        assert.equal((warnings[0] as { code: string }).code, 'E_MASQUERADE_CONTEXT_CHANGED')
      } else {
        assert.isFalse(continued)
        assert.equal(responseState.status, 409)
      }
    }
  })

  test('does not apply the control-body limit to covered business requests', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const mode = await service.status({})
    const payload = 'x'.repeat(9000)
    const { ctx } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken, payload },
    })
    let continued = false
    await new MasqueradeContextMiddleware().handle(ctx, async () => {
      continued = true
    })
    assert.isTrue(continued)
  })

  test('blocked responses carry blockedBy and other codes do not', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service, {}, 'edit')
    const mode = await service.status({})
    const { ctx, responseState } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
    })
    let continued = false
    const cause: MasqueradeBlockedBy = 'mutation_not_allowed'
    try {
      await new MasqueradeContextMiddleware().handle(ctx, async () => {
        continued = true
      })
    } catch (error) {
      if (!isMasqueradeRequestError(error)) throw error
      error.handle(error, ctx)
    }
    assert.isFalse(continued)
    assert.equal(responseState.status, 403)
    assert.deepEqual(responseState.json, {
      errors: [
        {
          code: 'E_MASQUERADE_ACTION_BLOCKED',
          message: 'Action is blocked while masquerading',
          blockedBy: cause,
        },
      ],
    })
    assert.equal(responseState.headers.get('cache-control'), 'no-store')

    const { ctx: sensitiveRoute, responseState: sensitiveResponse } = requestContext(f, {
      method: 'GET',
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web_effective'] }] }, sensitive()],
    })
    await handleWithDefaultExceptionHandler(sensitiveRoute, () =>
      new MasqueradeContextMiddleware().handle(sensitiveRoute, async () => {})
    )
    assert.deepEqual(sensitiveResponse.json, {
      errors: [
        {
          code: 'E_MASQUERADE_ACTION_BLOCKED',
          message: 'Action is blocked while masquerading',
          blockedBy: 'sensitive',
        },
      ],
    })
  })

  test('passes business context errors to the host exception handler', async ({ assert }) => {
    const f = fixture()
    const { ctx, responseState } = requestContext(f, { body: {} })
    let continued = false
    let received: unknown

    try {
      await new MasqueradeContextMiddleware().handle(ctx, async () => {
        continued = true
      })
    } catch (error) {
      received = error
    }

    assert.isFalse(continued)
    assert.instanceOf(received, masqueradeErrors.E_MASQUERADE_CONTEXT_REQUIRED)
    assert.equal(
      (received as InstanceType<typeof masqueradeErrors.E_MASQUERADE_CONTEXT_REQUIRED>).code,
      'E_MASQUERADE_CONTEXT_REQUIRED'
    )
    ;(received as InstanceType<typeof masqueradeErrors.E_MASQUERADE_CONTEXT_REQUIRED>).handle(
      received,
      ctx
    )
    assert.deepEqual(responseState.json, {
      errors: [{ code: 'E_MASQUERADE_CONTEXT_REQUIRED', message: 'Masquerade context required' }],
    })
    assert.equal(responseState.headers.get('cache-control'), 'no-store')
  })

  test('view mode blocks unsafe requests on allowMutation routes with view_only', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const mode = await service.status({})
    const { ctx, responseState } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web_effective'] }] }, allowMutation()],
    })
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {})
    )
    assert.equal(responseBlockedBy(responseState.json), 'view_only')
    assert.deepEqual(responseState.json, {
      errors: [
        {
          code: 'E_MASQUERADE_ACTION_BLOCKED',
          message: 'Action is blocked while masquerading',
          blockedBy: 'view_only',
        },
      ],
    })
  })

  test('view mode blocks unsafe requests on unmarked routes with view_only, not mutation_not_allowed', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const mode = await service.status({})
    const { ctx, responseState } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
    })
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {})
    )
    assert.equal(responseBlockedBy(responseState.json), 'view_only')
  })

  test('an admitted context without access, and one with an unknown value, is blocked with view_only', async ({
    assert,
  }) => {
    for (const access of [undefined, 'unknown']) {
      const f = fixture()
      const service = await f.create()
      await f.start(service)
      const mode = await service.status({})
      const { ctx, responseState } = requestContext(f, {
        body: { _masqueradeContext: mode.contextToken },
        admit: overrideAdmissionAccess(access),
      })
      await handleWithDefaultExceptionHandler(ctx, () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {})
      )
      assert.equal(responseBlockedBy(responseState.json), 'view_only')
    }
  })

  test('refuses a safe request whose context header is stale and admits a current one', async ({
    assert,
  }) => {
    for (const enforcement of ['report', 'enforce'] as const) {
      const f = fixture()
      f.config.contextEnforcement = enforcement
      const service = await f.create()
      const idle = await service.status({})
      // Another session starts a view, so the idle token this tab still holds is stale.
      await f.start(service)
      const current = await service.status({})
      for (const method of ['GET', 'HEAD', 'OPTIONS']) {
        for (const [header, stale] of [
          [idle.contextToken, true],
          [current.contextToken, false],
        ] as const) {
          const { ctx, warnings, responseState } = requestContext(f, { method, header })
          let continued = false
          await handleWithDefaultExceptionHandler(ctx, () =>
            new MasqueradeContextMiddleware().handle(ctx, async () => {
              continued = true
            })
          )
          const label = `${enforcement} ${method} ${stale ? 'stale' : 'current'}`
          if (stale && enforcement === 'enforce') {
            assert.isFalse(continued, label)
            assert.equal(responseState.status, 409, label)
            assert.equal(errorCode(responseState.json), 'E_MASQUERADE_CONTEXT_CHANGED', label)
          } else {
            assert.isTrue(continued, label)
            assert.lengthOf(warnings, stale ? 1 : 0, label)
          }
        }
      }
    }
  })

  test('view mode admits GET, HEAD and OPTIONS', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const { ctx, responseState } = requestContext(f, { method })
      let continued = false
      await handleWithDefaultExceptionHandler(ctx, () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {
          continued = true
        })
      )
      assert.isTrue(continued, `${method} should continue in view mode`)
      assert.isUndefined(responseState.json)
    }
  })

  test('edit mode without allowMutation is mutation_not_allowed', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service, {}, 'edit')
    const mode = await service.status({})
    const { ctx, responseState } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
    })
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {})
    )
    assert.equal(responseBlockedBy(responseState.json), 'mutation_not_allowed')
  })

  test('edit mode with allowMutation reaches the handler under the target', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service, {}, 'edit')
    const mode = await service.status({})
    const { ctx } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web_effective'] }] }, allowMutation()],
    })
    let continued = false
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {
        continued = true
      })
    )
    assert.isTrue(continued)
    const resolved = await service.resolve({})
    assert.equal(resolved.effectiveId, 'b')
  })

  test('sensitive blocks every method in both levels', async ({ assert }) => {
    for (const access of ['view', 'edit'] as const) {
      for (const method of ['GET', 'POST']) {
        const f = fixture()
        const service = await f.create()
        await f.start(service, {}, access)
        const mode = await service.status({})
        const { ctx, responseState } = requestContext(f, {
          method,
          body: method === 'POST' ? { _masqueradeContext: mode.contextToken } : {},
          routeMiddleware: [
            { name: 'auth', args: [{ guards: ['web_effective'] }] },
            sensitive(),
            allowMutation(),
          ],
        })
        await handleWithDefaultExceptionHandler(ctx, () =>
          new MasqueradeContextMiddleware().handle(ctx, async () => {})
        )
        assert.equal(responseBlockedBy(responseState.json), 'sensitive')
      }
    }
  })

  test('the named masquerade marker blocks and allows exactly as the function markers', async ({
    assert,
  }) => {
    for (const [marker, access, method, blockedBy] of [
      ['sensitive', 'edit', 'GET', 'sensitive'],
      ['sensitive', 'edit', 'POST', 'sensitive'],
      ['allowMutation', 'edit', 'POST', undefined],
      ['allowMutation', 'view', 'POST', 'view_only'],
    ] as const) {
      const f = fixture()
      const service = await f.create()
      await f.start(service, {}, access)
      const mode = await service.status({})
      const { ctx, responseState } = requestContext(f, {
        method,
        body: method === 'POST' ? { _masqueradeContext: mode.contextToken } : {},
        routeMiddleware: [
          { name: 'auth', args: [{ guards: ['web_effective'] }] },
          { name: 'masquerade', args: [{ marker }] },
        ],
      })
      let continued = false
      await handleWithDefaultExceptionHandler(ctx, () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {
          continued = true
        })
      )
      assert.equal(responseBlockedBy(responseState.json), blockedBy)
      assert.equal(continued, blockedBy === undefined)
    }
  })

  test('the marker middleware refuses a registration under another name', async ({ assert }) => {
    const f = fixture()
    for (const [name, refused] of [
      ['masquerade', false],
      ['marker', true],
    ] as const) {
      const { ctx } = requestContext(f, {
        routeMiddleware: [sensitive(), { name, args: [{ marker: 'sensitive' }] }],
      })
      const run = new MasqueradeRouteMarkerMiddleware().handle(ctx, async () => 'next', {
        marker: 'sensitive',
      })
      if (refused)
        await assert.rejects(
          () => run,
          'Register MasqueradeRouteMarkerMiddleware as the named middleware "masquerade"'
        )
      else assert.equal(await run, 'next')
    }
  })

  test('a correctly named mutation marker runs when a sensitive marker takes precedence', async ({
    assert,
  }) => {
    const { ctx } = requestContext(fixture(), {
      routeMiddleware: [sensitive(), { name: 'masquerade', args: [{ marker: 'allowMutation' }] }],
    })
    const response = await new MasqueradeRouteMarkerMiddleware().handle(ctx, async () => 'next', {
      marker: 'allowMutation',
    })
    assert.equal(response, 'next')
  })

  test('context token errors take precedence over the access rule', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    for (const [token, status, code] of [
      [undefined, 428, 'E_MASQUERADE_CONTEXT_REQUIRED'],
      [`1.${'a'.repeat(32)}`, 409, 'E_MASQUERADE_CONTEXT_CHANGED'],
    ] as const) {
      const { ctx, responseState } = requestContext(f, {
        body: token === undefined ? {} : { _masqueradeContext: token },
      })
      await handleWithDefaultExceptionHandler(ctx, () =>
        new MasqueradeContextMiddleware().handle(ctx, async () => {})
      )
      assert.equal(responseState.status, status)
      assert.equal(errorCode(responseState.json), code)
      assert.isFalse(hasBlockedBy(responseState.json))
    }
  })

  test('report mode still applies the access rule', async ({ assert }) => {
    const f = fixture()
    f.config.contextEnforcement = 'report'
    const service = await f.create()
    await f.start(service)
    const { ctx, responseState, warnings } = requestContext(f, {})
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {})
    )
    assert.equal((warnings[0] as { code: string }).code, 'E_MASQUERADE_CONTEXT_REQUIRED')
    assert.equal(responseBlockedBy(responseState.json), 'view_only')
  })

  test('inherited group allowMutation behaves like a route marker', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service, {}, 'edit')
    const mode = await service.status({})
    const { ctx } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
      groupMiddleware: [allowMutation()],
    })
    let continued = false
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {
        continued = true
      })
    )
    assert.isTrue(continued)
  })

  test('skips explicit raw-guard routes without reading masquerade state', async ({ assert }) => {
    const f = fixture()
    let storeReads = 0
    const read = f.store.read.bind(f.store)
    f.store.read = async (owner) => {
      storeReads++
      return read(owner)
    }
    const { ctx } = requestContext(f, {
      routeMiddleware: [{ name: 'auth', args: { guards: ['web'] } }],
    })
    let runtimeCalls = 0
    const resolver = (
      ctx as unknown as { containerResolver: { make(name: string): Promise<unknown> } }
    ).containerResolver
    const resolveRuntime = resolver.make.bind(resolver)
    resolver.make = async (name: string) => {
      runtimeCalls++
      return resolveRuntime(name)
    }
    let continued = false
    await new MasqueradeContextMiddleware().handle(ctx, async () => {
      continued = true
    })
    assert.isTrue(continued)
    assert.equal(runtimeCalls, 1)
    assert.equal(storeReads, 0)
  })

  test('enforces routes using an alias of the effective session guard', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const mode = await service.status({})
    const { ctx, responseState } = requestContext(f, {
      body: { _masqueradeContext: mode.contextToken },
      routeMiddleware: [{ name: 'auth', args: { guards: ['web_alias'] } }],
    })
    let continued = false
    await handleWithDefaultExceptionHandler(ctx, () =>
      new MasqueradeContextMiddleware().handle(ctx, async () => {
        continued = true
      })
    )
    assert.isFalse(continued)
    assert.equal(responseState.status, 403)
  })
})

function responseBlockedBy(response: unknown): MasqueradeBlockedBy | undefined {
  const items = (response as { errors?: { blockedBy?: MasqueradeBlockedBy }[] } | undefined)?.errors
  return items?.[0]?.blockedBy
}

function errorCode(response: unknown): string | undefined {
  return (response as { errors?: { code?: string }[] } | undefined)?.errors?.[0]?.code
}

function hasBlockedBy(response: unknown): boolean {
  const first = (response as { errors?: object[] } | undefined)?.errors?.[0]
  return first !== undefined && 'blockedBy' in first
}

function overrideAdmissionAccess(
  access: string | undefined
): (
  request: object,
  fallback: () => Promise<RequestAdmission<unknown>>
) => Promise<RequestAdmission<unknown>> {
  return async (_request, fallback) => {
    const admitted = await fallback()
    const context = { ...admitted.context }
    if (access === undefined) delete context.access
    else Object.assign(context, { access })
    return Object.freeze({
      ...admitted,
      context: Object.freeze(context),
    }) as RequestAdmission<unknown>
  }
}

test('the effective guard admits the target only after masqueradeContext ran for the request', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const raw = { driverName: 'session', authenticate: async () => f.users.get('a') }
  const { ctx } = requestContext(f, { method: 'GET' })
  let user: unknown
  await new MasqueradeContextMiddleware().handle(ctx, async () => {
    user = await new EffectiveSessionGuard('web', ctx, raw as never).authenticate()
  })
  assert.strictEqual(user, f.users.get('b'))
  const { ctx: bypassed } = requestContext(f, { method: 'GET' })
  await assert.rejects(
    () => new EffectiveSessionGuard('web', bypassed, raw as never).authenticate(),
    'Masquerade is unavailable'
  )
})

test('idle effective authentication requires context middleware on unsafe routes', async ({
  assert,
}) => {
  const f = fixture()
  const raw = { driverName: 'session' }
  const service = await f.create()
  const current = await service.status({})
  const { ctx } = requestContext(f, { method: 'POST', header: current.contextToken })
  const guard = new EffectiveSessionGuard('web', ctx, raw as never)
  await assert.rejects(() => guard.authenticate(), masqueradeErrors.E_MASQUERADE_UNAVAILABLE)
  assert.isFalse(guard.isAuthenticated)

  await new MasqueradeContextMiddleware().handle(ctx, async () => {
    assert.strictEqual(await guard.authenticate(), f.users.get('a'))
    const matched = ctx as HttpContext
    if (matched.route) matched.route = { ...matched.route }
    await assert.rejects(() => guard.authenticate(), masqueradeErrors.E_MASQUERADE_UNAVAILABLE)
  })
  const { ctx: safeContext } = requestContext(f, { method: 'GET' })
  const safe = new EffectiveSessionGuard('web', safeContext, raw as never)
  assert.strictEqual(await safe.authenticate(), f.users.get('a'))
})
