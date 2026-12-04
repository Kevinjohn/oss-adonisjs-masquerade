// Core service failure paths: store reads, CAS and audit writes, observers, loggers, authority
// and permissions throws, and races. Happy paths go to core_service.spec.ts, admission to
// core_admission.spec.ts. Fixtures: fixture() and errorCode() in tests/helpers/core.ts.
import { test } from '@japa/runner'
import { errors as authErrors } from '@adonisjs/auth'
import { Exception } from '@adonisjs/core/exceptions'
import { errors } from '../index.ts'
import { fixture, errorCode } from './helpers/core.ts'

test('indeterminate committed start logs a safe diagnostic and never emits or records a false denial', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  f.observed.length = 0
  const cas = f.store.compareAndSet.bind(f.store)
  f.store.compareAndSet = async (input) => {
    await cas(input)
    return { status: 'indeterminate', transitionId: input.event.id }
  }
  assert.equal(
    await errorCode(() =>
      service.start(
        {},
        { targetId: 'b', reason: 'private case', expectedContext: idle.contextToken }
      )
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.deepEqual(f.observed, [])
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started']
  )
  const statusAfterIndeterminateStart = await service.status({})
  assert.isTrue(statusAfterIndeterminateStart.isMasquerading)
  assert.deepEqual(f.diagnostics, [
    {
      category: 'store',
      operation: 'compare_and_set',
      code: 'E_MASQUERADE_UNAVAILABLE',
      transitionId: f.store.events[0].id,
    },
  ])
  assert.notInclude(JSON.stringify(f.diagnostics), 'private case')
})

test('indeterminate committed stop does not emit success or record a false denial', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  f.observed.length = 0
  const cas = f.store.compareAndSet.bind(f.store)
  f.store.compareAndSet = async (input) => {
    await cas(input)
    return { status: 'indeterminate', transitionId: input.event.id }
  }
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: active.contextToken })),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.deepEqual(f.observed, [])
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'stopped']
  )
  const statusAfterIndeterminateStop = await service.status({})
  assert.isFalse(statusAfterIndeterminateStop.isMasquerading)
  assert.deepEqual(f.diagnostics, [
    {
      category: 'store',
      operation: 'compare_and_set',
      code: 'E_MASQUERADE_UNAVAILABLE',
      transitionId: f.store.events[1].id,
    },
  ])
})

test('CAS write and required outcome failures return 503 and leave authoritative state unchanged', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  f.store.compareAndSet = async () => {
    throw new Error('write failed')
  }
  assert.equal(await errorCode(() => f.start(service)), 'E_MASQUERADE_UNAVAILABLE')
  assert.isNull(await f.store.read(f.owner))
  assert.equal(f.store.events[0].kind, 'start_denied')
  assert.deepEqual(f.diagnostics, [
    { category: 'store', operation: 'compare_and_set', code: 'E_MASQUERADE_UNAVAILABLE' },
    { category: 'control', operation: 'start', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])
  f.diagnostics.length = 0
  f.store.recordControlOutcome = async () => {
    throw new Error('audit failed')
  }
  assert.equal(
    await errorCode(() =>
      service.start({}, { targetId: 'a', reason: 'case', expectedContext: idle.contextToken })
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: idle.contextToken })),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.isNull(await f.store.read(f.owner))
})

test('observer sync throws, rejected promises and rejected reporter cannot alter a committed result', async ({
  assert,
}) => {
  const f = fixture()
  const failure = new Error('listener failed')
  f.dependencies.emitter = {
    emit: () => {
      throw failure
    },
  }
  f.dependencies.logger = {
    info: () => Promise.reject(failure),
    error: (event) => {
      f.diagnostics.push(event)
    },
  }
  f.dependencies.observerErrorHandler = (error) => {
    f.failures.push(error)
    if (f.failures.length === 1) return Promise.reject(new Error('reporter rejected'))
    throw new Error('reporter threw')
  }
  const service = await f.create()
  const startedMode = await f.start(service)
  assert.isTrue(startedMode.isMasquerading)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.failures, [failure, failure])
  const entry = (operation: string) => ({
    category: 'observer',
    operation,
    code: 'E_MASQUERADE_UNAVAILABLE',
  })
  assert.sameDeepMembers(f.diagnostics, [
    entry('deliver'),
    entry('deliver'),
    entry('error_reporter'),
    entry('error_reporter'),
  ])
  assert.notInclude(JSON.stringify(f.diagnostics), failure.message)
  assert.lengthOf(f.store.events, 1)
})

test('never-settling observers are not awaited', async ({ assert }) => {
  const f = fixture()
  f.dependencies.emitter = { emit: () => new Promise(() => {}) }
  f.dependencies.logger = { info: () => new Promise(() => {}), error: () => new Promise(() => {}) }
  const modeWithPendingObservers = await f.start(await f.create())
  assert.isTrue(modeWithPendingObservers.isMasquerading)
})

test('authority and local-permissions throws preserve mode without admitting or logging secrets', async ({
  assert,
}) => {
  for (const failure of ['local', 'stamp', 'incarnation'] as const) {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const before = await f.store.read(f.owner)
    if (failure === 'local')
      f.config.permissions.canUseRequest = async () => {
        throw new Error('private failure')
      }
    if (failure === 'stamp') f.users.get('a')!.stamp = 's'.repeat(513)
    if (failure === 'incarnation')
      f.config.authority.incarnation = () => {
        throw new Error('private failure')
      }
    const next = await f.create()
    assert.equal(await errorCode(() => next.resolve({})), 'E_MASQUERADE_UNAVAILABLE')
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.lengthOf(f.store.events, 1)
  }
})

test('conflicting expiry cannot clear a newer committed selection', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  if (!active.isMasquerading) throw new Error('Expected active')
  f.state.now = Date.parse(active.expiresAt)
  const cas = f.store.compareAndSet.bind(f.store)
  f.store.compareAndSet = async (input) => {
    if (input.event.kind === 'expired') {
      f.store.compareAndSet = cas
      // A stop and new start committed just before the deadline win the race.
      f.state.now = Date.parse(active.expiresAt) - 1
      const stop = await service.stop({}, { expectedContext: active.contextToken })
      await service.start(
        {},
        { targetId: 'c', reason: 'new case', expectedContext: stop.contextToken }
      )
      f.state.now = Date.parse(active.expiresAt)
    }
    return cas(input)
  }
  const request = {}
  assert.equal(await errorCode(() => service.resolve(request)), 'E_MASQUERADE_CONTEXT_CHANGED')
  assert.equal(await errorCode(() => service.resolve(request)), 'E_MASQUERADE_CONTEXT_CHANGED')
  const selectionAfterConflictingExpiry = await service.resolve({})
  assert.equal(selectionAfterConflictingExpiry.effectiveId, 'c')
  assert.lengthOf(
    f.store.events.filter((event) => event.kind === 'expired'),
    0
  )
})

test('status and stop fail closed on store read failure without account or permissions reads', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  f.store.read = async () => {
    throw new Error('offline')
  }
  assert.equal(await errorCode(() => service.status({})), 'E_MASQUERADE_UNAVAILABLE')
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: '0.' + 'a'.repeat(64) })),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.equal(f.state.inspectCount, 0)
  assert.equal(f.state.permissionsCount, 0)
  assert.deepEqual(f.diagnostics, [
    { category: 'store', operation: 'read', code: 'E_MASQUERADE_UNAVAILABLE' },
    { category: 'store', operation: 'read', code: 'E_MASQUERADE_UNAVAILABLE' },
    { category: 'control', operation: 'stop', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])
})

test('authority and permissions failures log safe categories while preserving unavailable responses', async ({
  assert,
}) => {
  const authority = fixture()
  const authorityService = await authority.create()
  await authority.start(authorityService)
  authority.state.inspectThrows = true
  assert.equal(await errorCode(() => authorityService.resolve({})), 'E_MASQUERADE_UNAVAILABLE')
  assert.deepEqual(authority.diagnostics, [
    { category: 'authority', operation: 'inspect_account', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])

  const permissions = fixture()
  const policyService = await permissions.create()
  await permissions.start(policyService)
  permissions.state.permissionsThrows = true
  assert.equal(await errorCode(() => policyService.resolve({})), 'E_MASQUERADE_UNAVAILABLE')
  assert.deepEqual(permissions.diagnostics, [
    { category: 'permissions', operation: 'can_masquerade', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])

  const requestPolicy = fixture()
  const requestPolicyService = await requestPolicy.create()
  await requestPolicy.start(requestPolicyService)
  requestPolicy.state.localThrows = true
  assert.equal(await errorCode(() => requestPolicyService.resolve({})), 'E_MASQUERADE_UNAVAILABLE')
  assert.deepEqual(requestPolicy.diagnostics, [
    { category: 'permissions', operation: 'can_use_request', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])

  const stamp = fixture()
  const stampService = await stamp.create()
  const stampIdle = await stampService.status({})
  stamp.state.malformedStamp = true
  assert.equal(
    await errorCode(() =>
      stampService.start(
        {},
        {
          targetId: 'b',
          reason: 'private stamp case',
          expectedContext: stampIdle.contextToken,
        }
      )
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.deepEqual(stamp.diagnostics, [
    { category: 'authority', operation: 'security_stamp', code: 'E_MASQUERADE_UNAVAILABLE' },
    { category: 'control', operation: 'start', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])
  assert.notInclude(JSON.stringify(stamp.diagnostics), 'private stamp case')
})

test('unexpected actor authentication failures log one diagnostic; refusals log none', async ({
  assert,
}) => {
  const entry = {
    category: 'authority',
    operation: 'authenticate_actor',
    code: 'E_MASQUERADE_UNAVAILABLE',
  }
  const adapterFailure = new errors.E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED()
  const unknown = new Error('private adapter failure')
  for (const [failure, expected] of [
    [adapterFailure, [entry]],
    [unknown, [entry]],
    [new errors.E_MASQUERADE_NOT_ALLOWED(), []],
    [new authErrors.E_UNAUTHORIZED_ACCESS('native', { guardDriverName: 'session' }), []],
    // A custom adapter's own client error, such as a suspended operator, keeps its status.
    [new Exception('Suspended', { status: 403, code: 'E_SUSPENDED' }), []],
  ] as const) {
    const f = fixture()
    const service = await f.create()
    f.dependencies.authenticateActor = async () => {
      throw failure
    }
    let error: unknown
    try {
      await service.status({})
    } catch (caught) {
      error = caught
    }
    assert.deepEqual(f.diagnostics, expected)
    if (failure === unknown) {
      assert.instanceOf(error, errors.E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED)
      assert.strictEqual((error as Error).cause, unknown)
      assert.notInclude(JSON.stringify(f.diagnostics), 'private')
    } else assert.strictEqual(error, failure)
  }

  const invalid = fixture()
  const invalidService = await invalid.create()
  invalid.dependencies.authenticateActor = async () => ({ id: '' }) as never
  assert.equal(await errorCode(() => invalidService.status({})), 'E_MASQUERADE_UNAVAILABLE')
  assert.deepEqual(invalid.diagnostics, [entry])
})

test('malformed inspection stamps log a bounded authority diagnostic and leave active state intact', async ({
  assert,
}) => {
  for (const account of ['a', 'b']) {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.users.get(account)!.stamp = ''

    assert.equal(await errorCode(() => service.resolve({})), 'E_MASQUERADE_UNAVAILABLE')
    assert.deepEqual(f.diagnostics, [
      { category: 'authority', operation: 'security_stamp', code: 'E_MASQUERADE_UNAVAILABLE' },
    ])
    const status = await service.status({})
    assert.isTrue(status.isMasquerading)
    assert.lengthOf(f.store.events, 1)
  }
})

test('actor stamp revocation invalidates before an unrelated malformed target stamp', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  f.users.get('a')!.stamp = 'revoked'
  f.users.get('b')!.stamp = ''

  assert.equal(await errorCode(() => service.resolve({})), 'E_MASQUERADE_CONTEXT_CHANGED')
  const status = await service.status({})
  assert.isFalse(status.isMasquerading)
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'invalidated']
  )
  assert.deepEqual(f.diagnostics, [])
})

test('denied controls and required audit failures log bounded diagnostics without sensitive data', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  f.state.permissions = false
  assert.equal(
    await errorCode(() =>
      service.start(
        {},
        {
          targetId: 'b',
          reason: 'private case detail',
          expectedContext: idle.contextToken,
        }
      )
    ),
    'E_MASQUERADE_NOT_ALLOWED'
  )
  assert.deepEqual(f.diagnostics, [
    { category: 'permissions', operation: 'can_masquerade', code: 'E_MASQUERADE_NOT_ALLOWED' },
    { category: 'control', operation: 'start', code: 'E_MASQUERADE_NOT_ALLOWED' },
  ])
  assert.notInclude(JSON.stringify(f.diagnostics), 'private case detail')
  assert.notInclude(JSON.stringify(f.diagnostics), 'actorId')
  assert.notInclude(JSON.stringify(f.diagnostics), 'targetId')

  f.diagnostics.length = 0
  const staleContext = `${idle.contextToken.slice(0, -1)}${idle.contextToken.endsWith('0') ? '1' : '0'}`
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: staleContext })),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
  assert.deepEqual(f.diagnostics, [
    { category: 'control', operation: 'stop', code: 'E_MASQUERADE_CONTEXT_CHANGED' },
  ])

  f.diagnostics.length = 0
  f.store.recordControlOutcome = async () => {
    throw new Error('sensitive audit-store details')
  }
  assert.equal(
    await errorCode(() =>
      service.start(
        {},
        { targetId: 'b', reason: 'secret reason', expectedContext: idle.contextToken }
      )
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.deepEqual(f.diagnostics, [
    { category: 'permissions', operation: 'can_masquerade', code: 'E_MASQUERADE_NOT_ALLOWED' },
    { category: 'control', operation: 'start', code: 'E_MASQUERADE_NOT_ALLOWED' },
    { category: 'store', operation: 'record_control_outcome', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])
  assert.notInclude(JSON.stringify(f.diagnostics), 'sensitive audit-store details')
  assert.notInclude(JSON.stringify(f.diagnostics), 'secret reason')
})

test('diagnostic logger sync throws and rejected promises cannot change public failures', async ({
  assert,
}) => {
  for (const failure of ['throw', 'reject'] as const) {
    const f = fixture()
    let calls = 0
    f.dependencies.logger.error = () => {
      calls++
      if (failure === 'throw') throw new Error('logger failure')
      return Promise.reject(new Error('logger rejection'))
    }
    const service = await f.create()
    f.store.read = async () => {
      throw new Error('store failure')
    }
    assert.equal(await errorCode(() => service.status({})), 'E_MASQUERADE_UNAVAILABLE')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, 1)
  }
})

test('idle stop does not record a denial when its noop outcome acknowledgement fails', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  const record = f.store.recordControlOutcome.bind(f.store)
  f.store.recordControlOutcome = async (event) => {
    await record(event)
    throw new Error('outcome acknowledgement lost')
  }

  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: idle.contextToken })),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['control_noop']
  )
})

test('simultaneous stop and start with one context cannot replace the active mode', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  const outcomes = await Promise.allSettled([
    service.stop({}, { expectedContext: active.contextToken }),
    service.start({}, { targetId: 'c', reason: 'case', expectedContext: active.contextToken }),
  ])
  assert.equal(outcomes[0].status, 'fulfilled')
  assert.equal(outcomes[1].status, 'rejected')
  assert.equal((await f.store.read(f.owner))!.state, 'idle')
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'stopped', 'start_denied']
  )
})

test('expired start first clears and rejects stale intent rather than selecting another target', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  if (!active.isMasquerading) throw new Error('Expected active')
  f.state.now = Date.parse(active.expiresAt)
  assert.equal(
    await errorCode(() =>
      service.start({}, { targetId: 'c', reason: 'case', expectedContext: active.contextToken })
    ),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
  assert.equal((await f.store.read(f.owner))!.state, 'idle')
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'expired', 'start_denied']
  )
})

for (const missingOutcome of [null, undefined]) {
  for (const operation of ['start', 'stop'] as const) {
    test(`committed ${operation} with ${missingOutcome} outcome is unknown without false denial`, async ({
      assert,
    }) => {
      const f = fixture()
      const service = await f.create()
      const initial = operation === 'stop' ? await f.start(service) : await service.status({})
      f.observed.length = 0
      const cas = f.store.compareAndSet.bind(f.store)
      f.store.compareAndSet = async (input) => {
        await cas(input)
        return missingOutcome as never
      }
      const invoke =
        operation === 'start'
          ? () =>
              service.start(
                {},
                { targetId: 'b', reason: 'private case', expectedContext: initial.contextToken }
              )
          : () => service.stop({}, { expectedContext: initial.contextToken })
      assert.equal(await errorCode(invoke), 'E_MASQUERADE_UNAVAILABLE')
      assert.deepEqual(f.observed, [])
      const last = f.store.events.at(-1)!
      assert.equal(last.kind, operation === 'start' ? 'started' : 'stopped')
      assert.deepEqual(f.diagnostics, [
        {
          category: 'store',
          operation: 'compare_and_set',
          code: 'E_MASQUERADE_UNAVAILABLE',
          transitionId: last.id,
        },
      ])
      assert.lengthOf(f.store.events, operation === 'start' ? 1 : 2)
    })
  }
}

test('failed expired-start denial audit preserves committed expiry and returns 503 without compensation', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  if (!active.isMasquerading) throw new Error('Expected active')
  f.state.now = Date.parse(active.expiresAt)
  f.store.recordControlOutcome = async () => {
    throw new Error('audit failed')
  }
  assert.equal(
    await errorCode(() =>
      service.start({}, { targetId: 'c', reason: 'case', expectedContext: active.contextToken })
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.equal((await f.store.read(f.owner))!.state, 'idle')
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'expired']
  )
  const fresh = await service.resolve({})
  assert.equal(fresh.effectiveId, 'a')
})

test('an invalid transition or control outcome refused by the store keeps its class', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  f.store.compareAndSet = async () => {
    throw new errors.E_MASQUERADE_INVALID_TRANSITION()
  }
  await assert.rejects(() => f.start(service), errors.E_MASQUERADE_INVALID_TRANSITION)
  assert.equal(f.store.events[0].kind, 'start_denied')
  f.store.recordControlOutcome = async () => {
    throw new errors.E_MASQUERADE_INVALID_TRANSITION()
  }
  await assert.rejects(
    () => service.stop({}, { expectedContext: idle.contextToken }),
    errors.E_MASQUERADE_INVALID_TRANSITION
  )
  assert.isTrue(
    f.diagnostics.some(
      (item) => (item as { operation?: string }).operation === 'record_control_outcome'
    )
  )
})
