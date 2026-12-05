import { test } from '@japa/runner'
import { Exception, RuntimeException } from '@adonisjs/core/exceptions'
import { errors } from '../index.ts'
import * as sourceErrors from '../src/errors.ts'
import { isMasqueradeRequestError } from '../src/http/main.ts'
import { fixture } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'

test.group('Masquerade exceptions', () => {
  test('exports every exception module member through the errors namespace', ({ assert }) => {
    assert.deepEqual(Object.keys(errors).sort(), Object.keys(sourceErrors).sort())
    assert.equal(errors.E_MASQUERADE_INVALID_MODE_ROW, sourceErrors.E_MASQUERADE_INVALID_MODE_ROW)
  })

  test('falls back to English when ctx.i18n is present but unset', ({ assert }) => {
    const error = new errors.E_MASQUERADE_NOT_ALLOWED()
    assert.equal(error.getResponseMessage({ i18n: undefined } as never), error.message)
  })

  test('uses the AdonisJS exception base and exposes a stable identifier', ({ assert }) => {
    const error = new errors.E_MASQUERADE_NOT_ALLOWED()

    assert.instanceOf(error, Exception)
    assert.isTrue(isMasqueradeRequestError(error))
    assert.isFalse(isMasqueradeRequestError(new RuntimeException()))
    assert.isFalse(isMasqueradeRequestError({ code: error.code }))
    assert.equal(error.identifier, 'errors.E_MASQUERADE_NOT_ALLOWED')
    assert.equal(error.status, 403)
    assert.equal(error.code, 'E_MASQUERADE_NOT_ALLOWED')
  })

  test('exposes a distinct constructor with the previous code, status and fallback for each cause', ({
    assert,
  }) => {
    const cases = [
      [
        new errors.E_MASQUERADE_UNAUTHENTICATED(),
        'E_MASQUERADE_UNAUTHENTICATED',
        401,
        'Actor authentication required',
      ],
      [
        new errors.E_MASQUERADE_NOT_ALLOWED(),
        'E_MASQUERADE_NOT_ALLOWED',
        403,
        'Masquerade is not allowed',
      ],
      [
        new errors.E_MASQUERADE_ACTION_BLOCKED('sensitive'),
        'E_MASQUERADE_ACTION_BLOCKED',
        403,
        'Action is blocked while masquerading',
      ],
      [
        new errors.E_MASQUERADE_ALREADY_ACTIVE(),
        'E_MASQUERADE_ALREADY_ACTIVE',
        409,
        'Masquerade is already active',
      ],
      [
        new errors.E_MASQUERADE_CONTEXT_CHANGED(),
        'E_MASQUERADE_CONTEXT_CHANGED',
        409,
        'Masquerade context changed',
      ],
      [
        new errors.E_MASQUERADE_INVALID_INPUT(),
        'E_MASQUERADE_INVALID_INPUT',
        422,
        'Invalid masquerade input',
      ],
      [
        new errors.E_MASQUERADE_CONTEXT_REQUIRED(),
        'E_MASQUERADE_CONTEXT_REQUIRED',
        428,
        'Masquerade context required',
      ],
      [
        new errors.E_MASQUERADE_UNAVAILABLE(),
        'E_MASQUERADE_UNAVAILABLE',
        503,
        'Masquerade is unavailable',
      ],
    ] as const
    assert.equal(new Set(cases.map(([error]) => error.constructor)).size, cases.length)
    for (const [error, code, status, message] of cases) {
      assert.equal(error.constructor, errors[code])
      assert.equal(error.code, code)
      assert.equal(error.status, status)
      assert.equal(error.message, message)
    }
  })

  test('names the field in setup exception messages', ({ assert }) => {
    const store = new errors.E_MASQUERADE_INVALID_STORE('store.activeBatch')
    const config = new errors.E_MASQUERADE_INVALID_CONFIGURATION('authority')

    assert.equal(store.message, 'Invalid masquerade store for environment: store.activeBatch')
    assert.equal(store.field, 'store.activeBatch')
    assert.equal(store.code, 'E_MASQUERADE_INVALID_STORE')
    assert.equal(config.message, 'Invalid masquerade configuration: authority')
    assert.equal(config.field, 'authority')
    assert.equal(config.code, 'E_MASQUERADE_INVALID_CONFIGURATION')
  })

  test('builds progress exception messages from their own fields', ({ assert }) => {
    const commitFailure = new errors.E_MASQUERADE_UNKNOWN_COMMIT()
    const stop = new errors.E_MASQUERADE_STOP_PROGRESS('stop_commit', 2, commitFailure, 1)
    assert.equal(
      stop.message,
      'Stop failed during stop_commit: confirmed stopped 2 mode(s) and cleared 1 expired mode(s). The failed transition may also have committed.'
    )
    assert.equal(stop.expired, 1)
    const legacyStop = new errors.E_MASQUERADE_STOP_PROGRESS('read', 3, new Error('read'))
    assert.equal(legacyStop.message, 'Stop failed during read: confirmed stopped 3 mode(s).')
    assert.equal(legacyStop.expired, 0)

    const storeFailure = new Error('store failed')
    const prune = new errors.E_MASQUERADE_PRUNE_PROGRESS(
      'expiry_commit',
      { expired: 4, eventsDeleted: 5 },
      true,
      { cause: storeFailure }
    )
    assert.equal(
      prune.message,
      'Prune failed during expiry_commit: confirmed expired 4 mode(s); confirmed deleted 5 event(s). The failed operation may also have committed.'
    )
    assert.equal(prune.cause, storeFailure)
    const legacyPrune = new errors.E_MASQUERADE_PRUNE_PROGRESS('read', {
      expired: 0,
      eventsDeleted: 1,
    })
    assert.equal(
      legacyPrune.message,
      'Prune failed during read: confirmed expired 0 mode(s); confirmed deleted 1 event(s).'
    )
    const skipped = new errors.E_MASQUERADE_PRUNE_PROGRESS(
      'read',
      { expired: 0, eventsDeleted: 0 },
      false,
      { cause: storeFailure, skippedPhase: 'malformed_row' }
    )
    assert.equal(
      skipped.message,
      'Prune failed during read: confirmed expired 0 mode(s); confirmed deleted 0 event(s). Earlier row(s) were also skipped during malformed_row.'
    )
    assert.equal(skipped.skippedPhase, 'malformed_row')

    for (const error of [stop, prune]) {
      assert.equal(error.code, 'E_MASQUERADE_UNAVAILABLE')
      const { ctx, responseState } = requestContext(fixture(), {})
      error.handle(error, ctx)
      assert.deepEqual(responseState.json, {
        errors: [{ code: 'E_MASQUERADE_UNAVAILABLE', message: 'Masquerade is unavailable' }],
      })
    }
  })

  test('exports one unavailable class per cause with the unavailable code and response', ({
    assert,
  }) => {
    const causes = [
      errors.E_MASQUERADE_STORE_UNAVAILABLE,
      errors.E_MASQUERADE_CLOCK_INVALID,
      errors.E_MASQUERADE_AUTHORITY_FAILED,
      errors.E_MASQUERADE_PERMISSION_FAILED,
      errors.E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED,
      errors.E_MASQUERADE_GUARD_WIRING,
      errors.E_MASQUERADE_ACCOUNT_KIT_ROUTES,
      errors.E_MASQUERADE_INVALID_TRANSITION,
      errors.E_MASQUERADE_STOP_CONFLICT,
    ]
    assert.equal(new Set(causes).size, causes.length)
    const base = requestContext(fixture(), {})
    new errors.E_MASQUERADE_UNAVAILABLE().handle(undefined, base.ctx)
    for (const Cause of causes) {
      assert.notEqual(Cause, errors.E_MASQUERADE_UNAVAILABLE)
      const cause = new Error('inner')
      const error = new Cause({ cause })
      assert.instanceOf(error, errors.E_MASQUERADE_UNAVAILABLE)
      assert.isTrue(isMasqueradeRequestError(error))
      assert.equal(error.code, 'E_MASQUERADE_UNAVAILABLE')
      assert.equal(error.status, 503)
      assert.equal(error.message, 'Masquerade is unavailable')
      assert.equal(error.identifier, 'errors.E_MASQUERADE_UNAVAILABLE')
      assert.equal(error.cause, cause)
      assert.notInclude(JSON.stringify(error), 'inner')
      const { ctx, responseState } = requestContext(fixture(), {})
      error.handle(error, ctx)
      assert.equal(JSON.stringify(responseState.json), JSON.stringify(base.responseState.json))
      assert.equal(responseState.status, base.responseState.status)
      assert.deepEqual(responseState.headers, base.responseState.headers)
    }
  })

  test('uses the AdonisJS runtime exception base for setup errors', ({ assert }) => {
    const setupError = new errors.E_MASQUERADE_INVALID_CONFIGURATION('authority')

    assert.instanceOf(setupError, RuntimeException)
    assert.isFalse(isMasqueradeRequestError(setupError))
    assert.isFalse(setupError instanceof TypeError)
  })

  test('looks up a stable code with the English fallback even after error fields change', ({
    assert,
  }) => {
    const { ctx, responseState } = requestContext(fixture(), {})
    let lookup: { id: string; fallback: string } | undefined
    ;(ctx as unknown as { i18n: unknown }).i18n = {
      t: (id: string, _data: Record<string, unknown>, fallback: string) => {
        lookup = { id, fallback }
        return 'translated'
      },
    }
    const error = new errors.E_MASQUERADE_CONTEXT_REQUIRED()
    Object.defineProperty(error, 'identifier', { value: 'errors.mutable' })
    error.message = 'mutable message'

    error.handle(error, ctx)

    assert.deepEqual(lookup, {
      id: 'errors.E_MASQUERADE_CONTEXT_REQUIRED',
      fallback: 'Masquerade context required',
    })
    assert.deepEqual(responseState.json, {
      errors: [{ code: 'E_MASQUERADE_CONTEXT_REQUIRED', message: 'translated' }],
    })
  })

  test('uses the English message when the context has no i18n instance', ({ assert }) => {
    const { ctx, responseState } = requestContext(fixture(), {})
    new errors.E_MASQUERADE_CONTEXT_REQUIRED().handle(undefined, ctx)
    assert.deepEqual(responseState.json, {
      errors: [{ code: 'E_MASQUERADE_CONTEXT_REQUIRED', message: 'Masquerade context required' }],
    })
  })

  test('includes the blocked cause and preserves no-store cache headers', ({ assert }) => {
    const { ctx, responseState } = requestContext(fixture(), {})
    const error = new errors.E_MASQUERADE_ACTION_BLOCKED('mutation_not_allowed')

    error.handle(error, ctx)

    assert.deepEqual(responseState.json, {
      errors: [
        {
          code: 'E_MASQUERADE_ACTION_BLOCKED',
          message: 'Action is blocked while masquerading',
          blockedBy: 'mutation_not_allowed',
        },
      ],
    })
    assert.equal(responseState.headers.get('cache-control'), 'no-store')
    assert.deepEqual(responseState.varies, [['Accept', 'X-Masquerade-Context']])
  })

  test('keeps other error payloads unchanged and omits blockedBy', ({ assert }) => {
    const { ctx, responseState } = requestContext(fixture(), {})
    const error = new errors.E_MASQUERADE_CONTEXT_REQUIRED()
    Object.defineProperty(error, 'blockedBy', { value: 'sensitive' })
    error.handle(error, ctx)

    assert.deepEqual(responseState.json, {
      errors: [{ code: 'E_MASQUERADE_CONTEXT_REQUIRED', message: 'Masquerade context required' }],
    })
    assert.equal(responseState.headers.get('cache-control'), 'no-store')
    assert.equal('blockedBy' in (responseState.json as { errors: object[] }).errors[0]!, false)
  })
})
