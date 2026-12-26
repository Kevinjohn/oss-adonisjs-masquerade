import { validateConfig } from '../src/define_config.ts'
import { test } from '@japa/runner'
import { createMasqueradeService, errors } from '../index.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { AuditOutcomeCode, EventKind } from '../src/types.ts'
import { fixture, errorCode } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'
import { handleWithDefaultExceptionHandler } from './helpers/exception_handler.ts'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'

test(
  'a fixed-seed lifecycle sequence preserves the active-row and context invariant (seed {$self})'
)
  .with([0x5eed, 0xdec3, 0xdec0])
  .run(async ({ assert }, initialSeed) => {
    const covered = new Set<string>()
    const operations = ['start', 'resolve', 'stop', 'enforce'] as const

    const f = fixture()
    const service = await f.create()
    let seed = initialSeed
    let activeToken: string | undefined
    for (let step = 0; step < 32; step++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const message = `seed ${initialSeed}, step ${step}`
      const operation = operations[(seed >>> 16) % operations.length]
      covered.add(`${activeToken ? 'active' : 'idle'}:${operation}`)

      if (operation === 'start') {
        const current = await service.status({})
        const result = await errorCode(() =>
          service.start(
            {},
            { targetId: 'b', reason: 'sequence', expectedContext: current.contextToken }
          )
        )
        if (activeToken) {
          assert.equal(result, 'E_MASQUERADE_ALREADY_ACTIVE')
        } else {
          assert.equal(result, 'NO_ERROR')
          const started = await service.status({})
          activeToken = started.contextToken
        }
      } else if (operation === 'enforce') {
        const current = await service.status({})
        const before = await f.store.read(f.owner)
        const eventCount = f.store.events.length
        const { ctx, responseState } = requestContext(f, {
          body: { _masqueradeContext: current.contextToken },
        })
        let continued = false
        await handleWithDefaultExceptionHandler(ctx, () =>
          new MasqueradeContextMiddleware().handle(ctx, async () => {
            continued = true
          })
        )
        assert.equal(continued, !activeToken, `${message}: write access`)
        if (activeToken) {
          assert.equal(responseState.status, 403, `${message}: refusal status`)
          assert.deepEqual(responseState.json, {
            errors: [
              {
                code: 'E_MASQUERADE_ACTION_BLOCKED',
                message: 'Action is blocked while masquerading',
                blockedBy: 'view_only',
              },
            ],
          })
          assert.deepEqual(await f.store.read(f.owner), before, `${message}: refused write state`)
          assert.equal(f.store.events.length, eventCount, `${message}: refused write audit`)
        }
      } else if (operation === 'stop') {
        const current = await service.status({})
        await service.stop({}, { expectedContext: current.contextToken })
        activeToken = undefined
      } else {
        const resolved = await service.resolve({})
        assert.equal(resolved.effectiveId, activeToken ? 'b' : 'a')
      }

      const status = await service.status({})
      const row = await f.store.read(f.owner)
      assert.equal(status.isMasquerading, activeToken !== undefined, `${message}: status`)
      assert.equal(row?.state === 'active', activeToken !== undefined, `${message}: stored state`)
      if (activeToken) assert.equal(status.contextToken, activeToken, `${message}: context`)
    }
    assert.includeMembers(
      [...covered],
      [
        'idle:start',
        'idle:enforce',
        'active:start',
        'active:enforce',
        'active:stop',
        'active:resolve',
      ]
    )
  })

test('starts, rejects nesting, stops and preserves idle revisions', async ({ assert }) => {
  const store = new MemoryControlStore()
  const actor = { id: 'a', incarnation: 'a', user: { id: 'a' } }
  const service = await createMasqueradeService(
    validateConfig({
      authority: {
        namespace: 'test',
        guard: 'web',
        incarnation: 'id',
        inspectAccount: async (id: string) => ({
          subject: { id, incarnation: id, user: { id } },
          active: true,
          securityStamp: 'stamp',
        }),
      },
      permissions: { canMasquerade: async () => true },
      store: async () => store,
      retention: 'host-managed',
      contextEnforcement: 'enforce',
    }),
    {
      environment: 'test',
      authenticateActor: async () => actor,
      emitter: { emit() {} },
      logger: { info() {}, error() {} },
      observerErrorHandler() {},
    }
  )
  const idle = await service.status({})
  const active = await service.start(
    {},
    { targetId: 'b', reason: ' support ', expectedContext: idle.contextToken }
  )
  assert.isTrue(active.isMasquerading)
  await assert.rejects(
    () =>
      service.start({}, { targetId: 'b', reason: 'support', expectedContext: active.contextToken }),
    'Masquerade is already active'
  )
  const stopped = await service.stop({}, { expectedContext: active.contextToken })
  assert.isFalse(stopped.isMasquerading)
  assert.notEqual(stopped.contextToken, idle.contextToken)
  assert.deepEqual(await service.stop({}, { expectedContext: stopped.contextToken }), stopped)
  assert.deepEqual(
    store.events.map((event) => event.kind),
    ['started', 'start_denied', 'stopped', 'control_noop']
  )
})

test('start persists bounded reason and hashes; projections and observers expose only safe fields', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const view = await f.start(service)
  const row = await f.store.read(f.owner)
  assert.equal(row?.reason, 'support\ncase\t42')
  assert.match(row!.actorStampHash!, /^[a-f0-9]{64}$/)
  assert.notEqual(row!.actorStampHash, 'secret-a')
  assert.equal(f.store.events[0].reason, 'support\ncase\t42')
  const resolved = await service.resolve({})
  assert.equal(resolved.effectiveId, 'b')
  assert.isTrue(Object.isFrozen(resolved))
  assert.isTrue(Object.isFrozen(view))
  const safe = JSON.stringify([view, resolved, f.observed])
  for (const secret of ['secret-', 'private-model', 'support', 'stampHash', '"user"'])
    assert.notInclude(safe, secret)
})

test('start stores view by default and edit when requested', async ({ assert }) => {
  for (const access of [undefined, 'edit'] as const) {
    const f = fixture()
    const service = await f.create()
    const view = await f.start(service, {}, access)
    assert.equal((await f.store.read(f.owner))!.access, access ?? 'view')
    assert.equal(view.isMasquerading && view.access, access ?? 'view')
  }
})

test("started, stopped and invalidated events carry the row's access; observer payloads include it", async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service, {}, 'edit')
  assert.equal(f.store.events[0].access, 'edit')
  assert.equal((f.observed[0] as { access?: string }).access, 'edit')
  const produced: Array<string | undefined> = []
  const commit = f.store.compareAndSet.bind(f.store)
  f.store.compareAndSet = async (input) => {
    produced.push(input.event.access)
    // Let persistence validate the rest of the transition after inspecting the producer's value.
    input.event.access = 'edit'
    return commit(input)
  }
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: active.contextToken })),
    'NO_ERROR'
  )
  assert.equal(produced.at(-1), 'edit')
  assert.equal(f.store.events.at(-1)!.access, 'edit')
  const next = await f.start(service, {}, 'edit')
  f.state.edit = false
  assert.equal(await errorCode(() => service.resolve({})), 'E_MASQUERADE_CONTEXT_CHANGED')
  assert.equal(produced.at(-1), 'edit')
  assert.equal(f.store.events.at(-1)!.access, 'edit')
  assert.equal(f.store.events.at(-1)!.outcomeCode, 'edit_denied')
  assert.equal(next.isMasquerading && next.access, 'edit')
})

test('matching idle stop records a noop and never rotates the context', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const view = await service.status({})
  assert.deepEqual(await service.stop({}, { expectedContext: view.contextToken }), view)
  assert.isNull(await f.store.read(f.owner))
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['control_noop']
  )
})

test('stale start and stop cannot overwrite or clear the current winner', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  await f.start(service)
  const before = await f.store.read(f.owner)
  for (const operation of [
    () => service.start({}, { targetId: 'c', reason: 'case', expectedContext: idle.contextToken }),
    () => service.stop({}, { expectedContext: idle.contextToken }),
  ])
    assert.equal(await errorCode(operation), 'E_MASQUERADE_CONTEXT_CHANGED')
  assert.deepEqual(await f.store.read(f.owner), before)
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    ['started', 'start_denied', 'stop_denied']
  )
})

test('a malformed start token is audited with the requested fields before a row exists', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  assert.equal(
    await errorCode(() =>
      service.start(
        {},
        {
          targetId: 'peter-parker',
          access: 'view',
          reason: 'Support request',
          expectedContext: 'malformed',
        }
      )
    ),
    'E_MASQUERADE_CONTEXT_REQUIRED'
  )
  const [denied] = f.store.events
  assert.include(denied, {
    kind: 'start_denied',
    targetId: 'peter-parker',
    access: 'view',
    revision: 0,
  })
  assert.notProperty(denied, 'modeId')
  assert.notProperty(denied, 'reason')
  assert.isNull(await f.store.read(f.owner))
})

test('idle controls never attach a previous mode ID and denied starts retain bounded intent', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const absent = await service.status({})
  const old = await f.start(service)
  const idle = await service.stop({}, { expectedContext: old.contextToken })
  const row = await f.store.read(f.owner)
  assert.isNull(row?.modeId)
  assert.equal(f.store.events[1].modeId, f.store.events[0].modeId)

  const targetId = 'matt-murdock'
  for (const [operation, code] of [
    [
      () =>
        service.start(
          {},
          {
            targetId,
            access: 'edit',
            reason: 'Support request',
            expectedContext: absent.contextToken,
          }
        ),
      'E_MASQUERADE_CONTEXT_CHANGED',
    ],
    [
      () => service.stop({}, { expectedContext: absent.contextToken }),
      'E_MASQUERADE_CONTEXT_CHANGED',
    ],
    [() => service.stop({}, { expectedContext: idle.contextToken }), 'NO_ERROR'],
  ] as const)
    assert.equal(await errorCode(operation), code)
  assert.deepEqual(
    f.store.events.slice(2).map((event) => event.kind),
    ['start_denied', 'stop_denied', 'control_noop']
  )
  for (const event of f.store.events.slice(2)) assert.notProperty(event, 'modeId')
  const denied = f.store.events[2]
  assert.equal(denied.targetId, targetId)
  assert.equal(denied.access, 'edit')
  assert.notProperty(denied, 'targetIncarnation')
  assert.notProperty(denied, 'reason')
  assert.deepEqual(await f.store.read(f.owner), row)
})

test('two devices starting at the same context produce one winner and no fallback', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  const results = await Promise.allSettled(
    ['b', 'c'].map((targetId) =>
      service.start({}, { targetId, reason: 'case', expectedContext: idle.contextToken })
    )
  )
  assert.lengthOf(
    results.filter((result) => result.status === 'fulfilled'),
    1
  )
  const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
  assert.equal(rejected.reason.code, 'E_MASQUERADE_CONTEXT_CHANGED')
  assert.lengthOf(
    f.store.events.filter((event) => event.kind === 'started'),
    1
  )
  const winningEffectiveUser = await service.resolve({})
  assert.equal(winningEffectiveUser.effectiveId, (await f.store.read(f.owner))!.targetId)
})

test('stop ignores target deletion, denied policies and failing stamp access', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service, {}, 'edit')
  f.users.delete('b')
  f.state.permissionsThrows = true
  f.state.local = false
  f.state.malformedStamp = true
  f.state.inspectThrows = true
  f.state.editThrows = true
  const counts = [f.state.inspectCount, f.state.permissionsCount, f.state.editCount]
  assert.equal(
    await errorCode(() => service.stop({}, { expectedContext: active.contextToken })),
    'NO_ERROR'
  )
  const idle = await service.status({})
  assert.isFalse(idle.isMasquerading)
  assert.deepEqual([f.state.inspectCount, f.state.permissionsCount, f.state.editCount], counts)
  const row = await f.store.read(f.owner)
  for (const key of [
    'targetId',
    'targetIncarnation',
    'actorStampHash',
    'targetStampHash',
    'reason',
    'startedAt',
    'expiresAt',
  ] as const)
    assert.isNull(row![key])
  assert.equal(row!.revision, 2)
  assert.notEqual(row!.revisionNonce, active.contextToken.split('.')[1])
})

test('revision exhaustion fails closed without wrapping or transitions', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const row = (await f.store.read(f.owner))!
  const original = f.store.read.bind(f.store)
  f.store.read = async (owner) => {
    const result = await original(owner)
    return result ? { ...result, revision: Number.MAX_SAFE_INTEGER } : null
  }
  const view = { contextToken: `${Number.MAX_SAFE_INTEGER}.${row.revisionNonce}` }
  for (const operation of [
    () => service.status({}),
    () => service.resolve({}),
    () => service.stop({}, { expectedContext: view.contextToken }),
    () => service.start({}, { targetId: 'c', reason: 'case', expectedContext: view.contextToken }),
  ])
    assert.equal(await errorCode(operation), 'E_MASQUERADE_UNAVAILABLE')
  assert.equal((await original(f.owner))!.revision, row.revision)
})

test('optional reason starts without a reason and records none', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  const view = await service.start(
    {},
    { targetId: 'b', access: 'edit', expectedContext: idle.contextToken }
  )
  assert.isTrue(view.isMasquerading)
  assert.isNull((await f.store.read(f.owner))!.reason)
  assert.notProperty(f.store.events[0], 'reason')
  assert.notProperty(f.state.editInputs[0] as object, 'reason')
  const resolved = await service.resolve({})
  assert.equal(resolved.effectiveId, 'b')
})

test('required reason rejects a start without one and records the denial', async ({ assert }) => {
  const f = fixture()
  f.config.reason = 'required'
  const service = await f.create()
  const idle = await service.status({})
  assert.equal(
    await errorCode(() =>
      service.start({}, { targetId: 'b', reason: ' ', expectedContext: idle.contextToken })
    ),
    'E_MASQUERADE_INVALID_INPUT'
  )
  assert.isNull(await f.store.read(f.owner))
  assert.equal(f.store.events[0].kind, 'start_denied')
})

test('a start that finds a lapsed mode records its denial against the idle row it committed', async ({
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
  const [, expired, denied] = f.store.events
  assert.equal(expired!.kind, 'expired')
  assert.equal(denied!.kind, 'start_denied')
  assert.equal(denied!.revision, expired!.revision)
  assert.equal(denied!.targetId, 'c')
  assert.equal(denied!.access, 'view')
  assert.notProperty(denied, 'targetIncarnation')
})

test('stopping a lapsed mode records expiry, as admission and prune do', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  if (!active.isMasquerading) throw new Error('Expected active')
  f.state.now = Date.parse(active.expiresAt)
  const view = await service.stop({}, { expectedContext: active.contextToken })
  assert.isFalse(view.isMasquerading)
  assert.deepEqual(
    f.store.events.map((event) => [event.kind, event.outcomeCode]),
    [
      ['started', 'started'],
      ['expired', 'expired'],
    ]
  )
})

test('a denied second start records the attempted target without inheriting active target data', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  assert.equal(
    await errorCode(() =>
      service.start(
        {},
        { targetId: 'c', access: 'edit', reason: 'case', expectedContext: active.contextToken }
      )
    ),
    'E_MASQUERADE_ALREADY_ACTIVE'
  )
  const denied = f.store.events.at(-1)!
  assert.equal(denied.kind, 'start_denied')
  assert.equal(denied.targetId, 'c')
  assert.equal(denied.access, 'edit')
  assert.notProperty(denied, 'targetIncarnation')
  assert.notProperty(denied, 'reason')
  const persisted = await f.store.read(f.owner)
  assert.equal(persisted?.state, 'active')
  assert.equal(denied.modeId, persisted?.modeId)
})

test('every outcome code the service writes is a member of AuditOutcomeCode for its kind', async ({
  assert,
}) => {
  const errorCodes: Record<AuditOutcomeCode<'start_denied'>, true> = {
    E_MASQUERADE_UNAUTHENTICATED: true,
    E_MASQUERADE_NOT_ALLOWED: true,
    E_MASQUERADE_ACTION_BLOCKED: true,
    E_MASQUERADE_ALREADY_ACTIVE: true,
    E_MASQUERADE_CONTEXT_CHANGED: true,
    E_MASQUERADE_INVALID_INPUT: true,
    E_MASQUERADE_CONTEXT_REQUIRED: true,
    E_MASQUERADE_UNAVAILABLE: true,
  }
  // Each record must list exactly its kind's union, so the table cannot drift from the type.
  const vocabulary: { [Kind in EventKind]: Record<AuditOutcomeCode<Kind>, true> } = {
    started: { started: true },
    stopped: { stopped: true },
    expired: { expired: true },
    invalidated: {
      actor_ineligible: true,
      target_ineligible: true,
      actor_stamp: true,
      target_stamp: true,
      policy_denied: true,
      edit_denied: true,
      operator_stopped: true,
    },
    start_denied: errorCodes,
    stop_denied: errorCodes,
    control_noop: { idle: true },
  }
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  await service.stop({}, { expectedContext: idle.contextToken })
  const active = await f.start(service, {}, 'edit')
  await errorCode(() => f.start(service))
  await errorCode(() => service.stop({}, { expectedContext: 'stale' }))
  await service.stop({}, { expectedContext: active.contextToken })
  await f.start(service, {}, 'edit')
  f.state.edit = false
  await errorCode(() => service.resolve({}))
  const lapsed = await f.start(service)
  if (!lapsed.isMasquerading) throw new Error('Expected active')
  f.state.now = Date.parse(lapsed.expiresAt)
  await errorCode(() => service.resolve({}))
  assert.deepEqual(
    f.store.events.map((event) => event.kind),
    [
      'control_noop',
      'started',
      'start_denied',
      'stop_denied',
      'stopped',
      'started',
      'invalidated',
      'started',
      'expired',
    ]
  )
  for (const event of f.store.events)
    assert.property(vocabulary[event.kind], event.outcomeCode, `${event.kind} ${event.outcomeCode}`)
})

test('a lagging clock refuses a backdated transition with a clock diagnostic', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const writerNow = f.state.now
  await f.start(service)
  const active = await service.status({})
  const clockEntries = () =>
    f.diagnostics.filter((entry) => (entry as { operation?: string }).operation === 'clock')

  f.state.now = writerNow - 1000
  const refused = await service
    .stop({}, { expectedContext: active.contextToken })
    .catch((error: unknown) => error)
  assert.instanceOf(refused, errors.E_MASQUERADE_CLOCK_INVALID)
  assert.deepEqual(clockEntries(), [
    { category: 'store', operation: 'clock', code: 'E_MASQUERADE_UNAVAILABLE' },
  ])
  const kept = await f.store.read(f.owner)
  assert.equal(kept?.state, 'active')

  f.state.now = writerNow + 1000
  const stopped = await service.stop({}, { expectedContext: active.contextToken })
  assert.isFalse(stopped.isMasquerading)

  f.state.now = writerNow
  const idle = await service.status({})
  const refusedStart = await service
    .start({}, { targetId: 'b', reason: 'case', expectedContext: idle.contextToken })
    .catch((error: unknown) => error)
  assert.instanceOf(refusedStart, errors.E_MASQUERADE_CLOCK_INVALID)
  assert.lengthOf(clockEntries(), 2)
  const idleRow = await f.store.read(f.owner)
  assert.equal(idleRow?.state, 'idle')
})
