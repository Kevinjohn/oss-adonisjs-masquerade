import { validateConfig } from '../src/define_config.ts'
import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { createMasqueradeService, errors } from '../index.ts'
import { MAX_STOP_BATCHES, OPERATOR_STOP_OUTCOME, stopActiveModes } from '../src/stop_modes.ts'
import { errorCode, fixture } from './helpers/core.ts'
import { sqlFixture } from './helpers/sql_store.ts'

test.group('operator mode stop', () => {
  test("ends one actor's mode with an audited invalidation and no stamp read", async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const started = await f.start(service)
    const inspect = f.config.authority.inspectAccount
    f.config.authority.inspectAccount = async (id) => {
      const snapshot = await inspect(id)
      if (snapshot) {
        Object.defineProperty(snapshot, 'securityStamp', {
          get() {
            throw new Error('Operator stop must not read the stamp')
          },
        })
      }
      return snapshot
    }
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { actorId: 'a' }), {
      stopped: 1,
      expired: 0,
    })
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
    const event = f.store.events.at(-1)!
    assert.include(event, {
      kind: 'invalidated',
      outcomeCode: OPERATOR_STOP_OUTCOME,
      targetId: 'b',
      access: 'view',
      revision: row!.revision,
    })
    assert.isNull(row!.modeId)
    assert.equal(event.modeId, f.store.events[0].modeId)
    assert.include(f.observed.at(-1) as object, { kind: 'invalidated' })
    // The operator's next request is idle and must use the new context.
    const status = await service.status({})
    assert.isFalse(status.isMasquerading)
    assert.notEqual(status.contextToken, started.contextToken)
  })

  test('is a no-op without an event for an idle or unknown-row actor', async ({ assert }) => {
    const f = fixture()
    await f.create()
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { actorId: 'b' }), {
      stopped: 0,
      expired: 0,
    })
    assert.lengthOf(f.store.events, 0)
  })

  test('counts expired clears separately from operator stops', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    f.state.now += 24 * 60 * 60 * 1000
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { actorId: 'a' }), {
      stopped: 0,
      expired: 1,
    })
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true }), {
      stopped: 0,
      expired: 1,
      drained: true,
    })
    const ended = f.store.events.slice(-2)
    for (const event of ended) assert.include(event, { kind: 'expired', outcomeCode: 'expired' })
    assert.deepEqual(ended.map((event) => event.actorId).sort(), ['a', 'c'])
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
  })

  test('--all reports expired clears confirmed before a later failure', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    f.state.now += 24 * 60 * 60 * 1000
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    let commits = 0
    f.store.compareAndSet = async (input) => {
      if (++commits === 2) throw new Error('second commit failed')
      return compareAndSet(input)
    }
    let error: unknown
    try {
      await stopActiveModes(f.config, f.dependencies, { all: true })
    } catch (caught) {
      error = caught
    }
    assert.instanceOf(error, errors.E_MASQUERADE_STOP_PROGRESS)
    const progress = error as InstanceType<typeof errors.E_MASQUERADE_STOP_PROGRESS>
    assert.include(progress, { phase: 'stop_commit', stopped: 0, expired: 1 })
    assert.equal(
      progress.message,
      'Stop failed during stop_commit: confirmed stopped 0 mode(s) and cleared 1 expired mode(s).'
    )
    assert.equal(progress.code, 'E_MASQUERADE_UNAVAILABLE')
  })

  test('--all skips a batch candidate whose revision is no longer current', async ({ assert }) => {
    const f = fixture()
    await f.start(await f.create())
    const row = (await f.store.read(f.owner))!
    f.store.activeBatch = async () => [{ ...row, revision: row.revision + 1 }]
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true }), {
      stopped: 0,
      expired: 0,
      drained: false,
      reason: 'stalled',
    })
    assert.equal((await f.store.read(f.owner))!.state, 'active')
  })

  test('--actor refuses an authority answer for a different account', async ({ assert }) => {
    const f = fixture()
    await f.start(await f.create())
    const inspect = f.config.authority.inspectAccount
    f.config.authority.inspectAccount = async () => inspect('c')
    assert.equal(
      await errorCode(() => stopActiveModes(f.config, f.dependencies, { actorId: 'a' })),
      'E_MASQUERADE_INVALID_INPUT'
    )
    assert.equal((await f.store.read(f.owner))!.state, 'active')
  })

  test('a mode at its exact deadline is recorded as expired', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const active = await f.start(service)
    if (!active.isMasquerading) throw new Error('Expected active')
    f.state.now = Date.parse(active.expiresAt)
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { actorId: 'a' }), {
      stopped: 0,
      expired: 1,
    })
    assert.include(f.store.events.at(-1), { kind: 'expired', outcomeCode: 'expired' })
  })

  test('bounds the actor ID before the authority sees it, and refuses a year beyond 9999', async ({
    assert,
  }) => {
    const f = fixture()
    await f.start(await f.create())
    let inspected = 0
    const inspect = f.config.authority.inspectAccount
    f.config.authority.inspectAccount = async (id) => {
      inspected++
      return inspect(id)
    }
    assert.equal(
      await errorCode(() =>
        stopActiveModes(f.config, f.dependencies, { actorId: 'x'.repeat(256) })
      ),
      'E_MASQUERADE_INVALID_INPUT'
    )
    assert.equal(inspected, 0)
    f.state.now = Date.parse('+010000-01-01T00:00:00Z')
    let writes = 0
    const cas = f.store.compareAndSet.bind(f.store)
    f.store.compareAndSet = async (input) => {
      writes++
      return cas(input)
    }
    await assert.rejects(
      () => stopActiveModes(f.config, f.dependencies, { all: true }),
      errors.E_MASQUERADE_STOP_PROGRESS
    )
    await assert.rejects(
      () => stopActiveModes(f.config, f.dependencies, { actorId: 'a' }),
      errors.E_MASQUERADE_CLOCK_INVALID
    )
    assert.equal(writes, 0)
  })

  test('resolves the incarnation through the authority or the explicit value', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.users.delete('a')
    assert.equal(
      await errorCode(() => stopActiveModes(f.config, f.dependencies, { actorId: 'a' })),
      'E_MASQUERADE_INVALID_INPUT'
    )
    assert.deepEqual(
      await stopActiveModes(f.config, f.dependencies, { actorId: 'a', actorIncarnation: 'other' }),
      { stopped: 0, expired: 0 }
    )
    assert.deepEqual(
      await stopActiveModes(f.config, f.dependencies, { actorId: 'a', actorIncarnation: 'a' }),
      { stopped: 1, expired: 0 }
    )
    const ids = fixture()
    const idConfig = {
      ...ids.config,
      authority: { ...ids.config.authority, incarnation: 'id' as const },
    }
    const idService = await createMasqueradeService(validateConfig(idConfig), ids.dependencies)
    await ids.start(idService)
    const inspected = ids.state.inspectCount
    assert.deepEqual(await stopActiveModes(idConfig, ids.dependencies, { actorId: 'a' }), {
      stopped: 1,
      expired: 0,
    })
    assert.equal(ids.state.inspectCount, inspected)
  })

  test('validates namespace and requires actorIncarnation for cross-namespace stops', async ({
    assert,
  }) => {
    const f = fixture()
    const otherConfig = {
      ...f.config,
      authority: { ...f.config.authority, namespace: 'other-ns' },
    }
    const otherService = await createMasqueradeService(validateConfig(otherConfig), f.dependencies)
    await f.start(otherService)
    const otherOwner = { ...f.owner, namespace: 'other-ns' }
    const inspectionsBefore = f.state.inspectCount

    // Invalid namespace is rejected before touching the authority or store.
    assert.equal(
      await errorCode(() =>
        stopActiveModes(f.config, f.dependencies, {
          actorId: 'a',
          actorIncarnation: 'a',
          namespace: 'bad space',
        })
      ),
      'E_MASQUERADE_INVALID_INPUT'
    )

    // Cross-namespace stop without actorIncarnation is rejected.
    assert.equal(
      await errorCode(() =>
        stopActiveModes(f.config, f.dependencies, {
          actorId: 'a',
          namespace: 'other-ns',
        })
      ),
      'E_MASQUERADE_INVALID_INPUT'
    )
    assert.equal(f.state.inspectCount, inspectionsBefore)
    const activeRow = await f.store.read(otherOwner)
    assert.equal(activeRow?.state, 'active')

    // Valid cross-namespace stop with actorIncarnation succeeds.
    assert.deepEqual(
      await stopActiveModes(f.config, f.dependencies, {
        actorId: 'a',
        actorIncarnation: 'a',
        namespace: 'other-ns',
      }),
      { stopped: 1, expired: 0 }
    )
    assert.equal(f.state.inspectCount, inspectionsBefore)
    const idleRow = await f.store.read(otherOwner)
    assert.equal(idleRow?.state, 'idle')
  })

  test('a single stop that keeps losing its conditional write is a stop conflict', async ({
    assert,
  }) => {
    const f = fixture()
    await f.start(await f.create())
    let attempts = 0
    f.store.compareAndSet = async () => {
      attempts++
      return { status: 'conflict' }
    }
    const error = await stopActiveModes(f.config, f.dependencies, { actorId: 'a' }).catch(
      (caught: unknown) => caught
    )
    assert.instanceOf(error, errors.E_MASQUERADE_STOP_CONFLICT)
    assert.instanceOf(error, errors.E_MASQUERADE_UNAVAILABLE)
    assert.equal(attempts, 3)
  })

  test('retries a conflicting stop and stops the newer mode', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    let raced = false
    f.store.compareAndSet = async (input) => {
      if (!raced && input.event.outcomeCode === OPERATOR_STOP_OUTCOME) {
        raced = true
        const active = await service.status({})
        const idle = await service.stop({}, { expectedContext: active.contextToken })
        await service.start({}, { targetId: 'c', expectedContext: idle.contextToken })
      }
      return compareAndSet(input)
    }
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { actorId: 'a' }), {
      stopped: 1,
      expired: 0,
    })
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
    const operatorStops = f.store.events.filter((e) => e.outcomeCode === OPERATOR_STOP_OUTCOME)
    assert.lengthOf(operatorStops, 1)
    assert.equal(operatorStops[0].targetId, 'c')
  })

  test('a lagging clock refuses one stop and leaves the row as a stall in --all', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const writerNow = f.state.now
    await f.start(service)
    f.state.now = writerNow + 5000
    await f.start(service, { actorId: 'c' })
    const clockEntries = () =>
      f.diagnostics.filter((entry) => (entry as { operation?: string }).operation === 'clock')

    f.state.now = writerNow + 1000
    assert.instanceOf(
      await stopActiveModes(f.config, f.dependencies, { actorId: 'c' }).catch((error) => error),
      errors.E_MASQUERADE_CLOCK_INVALID
    )
    assert.lengthOf(clockEntries(), 1)
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true }), {
      stopped: 1,
      expired: 0,
      drained: false,
      reason: 'stalled',
    })
    assert.isAbove(clockEntries().length, 1)
    const stopped = await f.store.read(f.owner)
    assert.equal(stopped?.state, 'idle')
    const lagged = await f.store.read({ ...f.owner, actorId: 'c', actorIncarnation: 'c' })
    assert.equal(lagged?.state, 'active')
  })

  test('--all ends every active mode across batches', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true, batchSize: 1 }), {
      stopped: 2,
      expired: 0,
      drained: true,
    })
    assert.deepEqual(await f.store.activeBatch({ limit: 10 }), [])
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true }), {
      stopped: 0,
      expired: 0,
      drained: true,
    })
    for (const batchSize of [0, 1001])
      await assert.rejects(
        () => stopActiveModes(f.config, f.dependencies, { all: true, batchSize }),
        InvalidArgumentsException
      )
  })

  test('--all stops when a batch only conflicts', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.store.compareAndSet = async () => ({ status: 'conflict' })
    assert.deepEqual(await stopActiveModes(f.config, f.dependencies, { all: true }), {
      stopped: 0,
      expired: 0,
      drained: false,
      reason: 'stalled',
    })
  })

  for (const stage of ['candidate read', 'compare-and-set'] as const) {
    test(`--all confirms drain when another request clears the only mode during ${stage}`, async ({
      assert,
    }) => {
      const f = fixture()
      const service = await f.create()
      const active = await f.start(service)
      const stopFromRequest = () => service.stop({}, { expectedContext: active.contextToken })
      if (stage === 'candidate read') {
        const batch = f.store.activeBatch.bind(f.store)
        f.store.activeBatch = async (input) => {
          const candidates = await batch(input)
          if (candidates.length) await stopFromRequest()
          return candidates
        }
      } else {
        const compareAndSet = f.store.compareAndSet.bind(f.store)
        f.store.compareAndSet = async (input) => {
          if (input.event.outcomeCode === OPERATOR_STOP_OUTCOME) await stopFromRequest()
          return compareAndSet(input)
        }
      }
      const result = await stopActiveModes(f.config, f.dependencies, { all: true })
      assert.isTrue(result.drained)
      assert.equal(result.stopped, 0)
      assert.deepEqual(
        f.store.events.map((event) => event.kind),
        ['started', 'stopped']
      )
    })
  }

  test('--all reports its batch cap under continuous replacement', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    let active = await f.start(service)
    const batch = f.store.activeBatch.bind(f.store)
    let scans = 0
    f.store.activeBatch = async (input) => {
      scans++
      const candidates = await batch(input)
      const idle = await service.stop({}, { expectedContext: active.contextToken })
      active = await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })
      return candidates
    }
    const result = await stopActiveModes(f.config, f.dependencies, { all: true, batchSize: 1 })
    assert.deepEqual(result, { stopped: 0, expired: 0, drained: false, reason: 'batch_limit' })
    assert.equal(scans, MAX_STOP_BATCHES)
    assert.lengthOf(await batch({ limit: 1 }), 1)
  })

  test('concurrent stops on two SQL connections yield one winner and one event', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    try {
      const f = fixture()
      const config = { ...f.config, store: async () => sql.store }
      const otherConfig = { ...f.config, store: async () => sql.other }
      const service = await createMasqueradeService(validateConfig(config), f.dependencies)
      await f.start(service)
      const results = await Promise.all([
        stopActiveModes(config, f.dependencies, { actorId: 'a' }),
        stopActiveModes(otherConfig, f.dependencies, { actorId: 'a' }),
      ])
      assert.sameMembers(
        results.map((result) => result.stopped),
        [0, 1]
      )
      const row = await sql.store.read(f.owner)
      assert.equal(row?.state, 'idle')
      const events = await sql.client
        .knexQuery()
        .from('masquerade_events')
        .where('outcome_code', OPERATOR_STOP_OUTCOME)
      assert.lengthOf(events, 1)
    } finally {
      await sql.cleanup()
    }
  })
})
