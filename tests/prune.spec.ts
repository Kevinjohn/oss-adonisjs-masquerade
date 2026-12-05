import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { randomUUID } from 'node:crypto'
import { MAX_PRUNE_BATCH_SIZE, MAX_RETENTION_BATCHES, pruneMasquerade } from '../src/prune.ts'
import { createMasqueradeService } from '../src/service.ts'
import { errors } from '../index.ts'
import { fixture, errorCode } from './helpers/core.ts'
import { sqlFixture, transition } from './helpers/sql_store.ts'
import { buildModeRecord } from '../src/stores/lucid_row.ts'

test("prune expiry event carries the row's access", async ({ assert }) => {
  const f = fixture()
  await f.start(await f.create(), {}, 'edit')
  const commit = f.store.compareAndSet.bind(f.store)
  let producedAccess: string | undefined
  f.store.compareAndSet = async (input) => {
    producedAccess = input.event.access
    input.event.access = 'edit'
    return commit(input)
  }
  f.state.now += 901_000
  assert.equal(
    await errorCode(() => pruneMasquerade(f.config, f.dependencies, { batchSize: 1 })),
    'NO_ERROR'
  )
  assert.equal(producedAccess, 'edit')
  assert.equal(f.store.events.at(-1)!.access, 'edit')
})

test.group('pruneMasquerade', () => {
  test('a request-only store serves requests and prune names its missing capability', async ({
    assert,
  }) => {
    const f = fixture()
    const { read, compareAndSet, recordControlOutcome } = f.store
    const requestStore = {
      read: read.bind(f.store),
      compareAndSet: compareAndSet.bind(f.store),
      recordControlOutcome: recordControlOutcome.bind(f.store),
    }
    const config = { ...f.config, store: async () => requestStore }
    const service = await createMasqueradeService(config, f.dependencies)
    await f.start(service)
    const status = await service.status({ actorId: 'a' })
    assert.isTrue(status.isMasquerading)
    const error = await pruneMasquerade(config, f.dependencies).catch((caught: unknown) => caught)
    assert.instanceOf(error, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).field,
      'store.expiredBatch'
    )
    const testOnly = { ...requestStore, testOnly: true }
    const production = await createMasqueradeService(
      { ...config, store: async () => testOnly },
      { ...f.dependencies, environment: 'production' }
    ).catch((caught: unknown) => caught)
    assert.instanceOf(production, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal(
      (production as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).field,
      'store.testOnly'
    )
  })

  test('reports completed deletion and expiry before a definite later failure', async ({
    assert,
  }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    await f.start(await f.create())
    f.state.now += 2 * 86_400_000
    const candidate = (await f.store.read(f.owner))!
    f.store.expiredBatch = async () => [candidate, candidate]
    const read = f.store.read.bind(f.store)
    let reads = 0
    const readFailure = new Error('second read failed')
    f.store.read = async (owner) => {
      if (++reads === 2) throw readFailure
      return read(owner)
    }
    const error = await pruneMasquerade(f.config, f.dependencies).catch((caught: unknown) => caught)
    assert.instanceOf(error, errors.E_MASQUERADE_PRUNE_PROGRESS)
    assert.equal((error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).phase, 'read')
    assert.equal((error as Error).cause, readFailure)
    assert.deepEqual((error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).completed, {
      expired: 1,
      eventsDeleted: 1,
    })
    assert.isFalse((error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).indeterminate)
    const persisted = await read(f.owner)
    assert.equal(persisted?.state, 'idle')
    f.store.read = read
    assert.deepEqual(await pruneMasquerade(f.config, f.dependencies), {
      expired: 0,
      eventsDeleted: 0,
      retentionDrained: true,
    })
  })
  test('preserves a missing resolved store as a setup error', async ({ assert }) => {
    const f = fixture()
    const error = await pruneMasquerade(
      { ...f.config, store: async () => null as never },
      f.dependencies
    ).catch((caught: unknown) => caught)
    assert.instanceOf(error, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).code,
      'E_MASQUERADE_INVALID_STORE'
    )
    assert.equal((error as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).field, 'store')
  })

  test('preserves a missing store capability as a setup error', async ({ assert }) => {
    const f = fixture()
    f.store.expiredBatch = undefined as never
    const error = await pruneMasquerade(f.config, f.dependencies).catch((caught: unknown) => caught)
    assert.instanceOf(error, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).code,
      'E_MASQUERADE_INVALID_STORE'
    )
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_STORE>).field,
      'store.expiredBatch'
    )
  })

  test('normalizes a throwing store factory as operational unavailability', async ({ assert }) => {
    const f = fixture()
    const error = await pruneMasquerade(
      {
        ...f.config,
        store: async () => {
          throw new Error('store connection failed')
        },
      },
      f.dependencies
    ).catch((caught: unknown) => caught)
    assert.notInstanceOf(error, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal((error as { code: string }).code, 'E_MASQUERADE_UNAVAILABLE')
  })

  test('expires a still-current expired row and preserves the active audit projection', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.state.now += 901_000
    const result = await pruneMasquerade(f.config, f.dependencies, { batchSize: 1 })
    const row = await f.store.read(f.owner)
    assert.deepEqual(result, { expired: 1, eventsDeleted: 0, retentionDrained: true })
    assert.equal(row?.state, 'idle')
    assert.equal(row?.revision, 2)
    const expired = f.observed.find((event) => (event as { kind?: string }).kind === 'expired') as
      Record<string, unknown> | undefined
    assert.equal(expired?.targetId, 'b')
    assert.equal(expired?.targetIncarnation, 'b')
    assert.equal(expired?.outcomeCode, 'expired')
    assert.notProperty(expired ?? {}, 'reason')
    assert.notProperty(expired ?? {}, 'actorStampHash')
  })

  test('expires mixed namespaces by owner incarnation and retains idle rows', async ({
    assert,
  }) => {
    const f = fixture()
    const defaultService = await f.create()
    await f.start(defaultService)

    f.users.get('c')!.incarnation = 'actor-c-v2'
    f.users.get('b')!.incarnation = 'target-b-v2'
    const otherConfig = {
      ...f.config,
      authority: { ...f.config.authority, namespace: 'other' },
    }
    const otherService = await createMasqueradeService(otherConfig, f.dependencies)
    const otherIdleContext = await otherService.status({ actorId: 'c' })
    await otherService.start(
      { actorId: 'c' },
      {
        targetId: 'b',
        reason: 'other namespace mode',
        expectedContext: otherIdleContext.contextToken,
      }
    )
    const idleOwnerContext = await otherService.status({ actorId: 'a' })
    await otherService.start(
      { actorId: 'a' },
      {
        targetId: 'c',
        reason: 'mode to retain idle row',
        expectedContext: idleOwnerContext.contextToken,
      }
    )
    const idleMode = await otherService.status({ actorId: 'a' })
    await otherService.stop({ actorId: 'a' }, { expectedContext: idleMode.contextToken })

    f.state.now += 901_000
    const result = await pruneMasquerade(f.config, f.dependencies)

    assert.equal(result.expired, 2)
    const defaultRow = await f.store.read(f.owner)
    assert.equal(defaultRow?.state, 'idle')
    const otherOwner = {
      namespace: 'other',
      actorId: 'c',
      actorIncarnation: 'actor-c-v2',
    }
    const otherRow = await f.store.read(otherOwner)
    assert.equal(otherRow?.state, 'idle')
    const retainedIdleOwner = {
      namespace: 'other',
      actorId: 'a',
      actorIncarnation: 'a',
    }
    const retainedIdleRow = await f.store.read(retainedIdleOwner)
    assert.equal(retainedIdleRow?.state, 'idle')
    const expiredEvents = f.observed.filter(
      (event) => (event as { kind?: string }).kind === 'expired'
    ) as Array<Record<string, unknown>>
    const distinctExpiredEvents = [
      ...new Map(expiredEvents.map((event) => [event.id, event])).values(),
    ]
    assert.deepEqual(
      distinctExpiredEvents.map(
        ({ namespace, actorId, actorIncarnation, targetId, targetIncarnation }) => ({
          namespace,
          actorId,
          actorIncarnation,
          targetId,
          targetIncarnation,
        })
      ),
      [
        {
          namespace: 'test',
          actorId: 'a',
          actorIncarnation: 'a',
          targetId: 'b',
          targetIncarnation: 'b',
        },
        {
          namespace: 'other',
          actorId: 'c',
          actorIncarnation: 'actor-c-v2',
          targetId: 'b',
          targetIncarnation: 'target-b-v2',
        },
      ]
    )
  })

  test('does not clear a newer revision after an expired batch snapshot', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.state.now += 901_000
    const expiredBatch = f.store.expiredBatch.bind(f.store)
    let raced = false
    f.store.expiredBatch = async (input) => {
      const candidates = await expiredBatch(input)
      if (!raced && candidates.length) {
        raced = true
        const expireService = await f.create()
        const active = await expireService.status({})
        await expireService.stop({}, { expectedContext: active.contextToken })
        const idle = await expireService.status({})
        const restart = await f.create()
        await restart.start(
          {},
          { targetId: 'c', reason: 'new mode', expectedContext: idle.contextToken }
        )
      }
      return candidates
    }
    const result = await pruneMasquerade(f.config, f.dependencies)
    assert.equal(result.expired, 0)
    const winner = await f.store.read(f.owner)
    assert.equal(winner?.state, 'active')
    assert.equal(winner?.revision, 3)
    assert.equal(winner?.targetId, 'c')
  })

  test('does not prune events when retention is host-managed and never prunes idle rows', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const active = await f.start(service)
    await service.stop({}, { expectedContext: active.contextToken })
    const idle = await f.store.read(f.owner)
    assert.equal(idle?.state, 'idle')
    f.state.now += 400 * 86_400_000
    const pruneEvents = f.store.pruneEvents.bind(f.store)
    let called = false
    f.store.pruneEvents = async (input) => {
      called = true
      return pruneEvents(input)
    }
    const result = await pruneMasquerade(f.config, f.dependencies)
    assert.deepEqual(result, { expired: 0, eventsDeleted: 0, retentionDrained: true })
    assert.isFalse(called)
    assert.deepEqual(await f.store.read(f.owner), idle)
    assert.lengthOf(f.store.events, 2)
  })

  test('stops retention at the batch cap and reports it undrained', async ({ assert }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    const service = await f.create()
    await service.status({})
    f.state.now += 2 * 86_400_000
    let cutoff = ''
    let calls = 0
    f.store.pruneEvents = async ({ before, limit }) => {
      cutoff = before
      calls++
      return limit
    }
    const result = await pruneMasquerade(f.config, f.dependencies, { batchSize: 1 })
    assert.deepEqual(result, {
      expired: 0,
      eventsDeleted: MAX_RETENTION_BATCHES,
      retentionDrained: false,
    })
    assert.equal(calls, MAX_RETENTION_BATCHES)
    assert.equal(cutoff, '2026-01-02T00:00:00.000Z')
  })

  test('one pass drains every expired event in bounded batches', async ({ assert }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    const service = await f.create()
    for (let index = 0; index < 250; index++)
      await f.store.recordControlOutcome({
        ...f.owner,
        id: randomUUID(),
        at: '2025-12-01T00:00:00.000Z',
        kind: 'start_denied',
        outcomeCode: 'E_MASQUERADE_NOT_ALLOWED',
        revision: 0,
      })
    await service.status({})
    f.state.now += 2 * 86_400_000
    const limits: number[] = []
    const pruneEvents = f.store.pruneEvents.bind(f.store)
    f.store.pruneEvents = async (input) => {
      limits.push(input.limit)
      return pruneEvents(input)
    }
    const result = await pruneMasquerade(f.config, f.dependencies, { batchSize: 100 })
    assert.deepEqual(result, { expired: 0, eventsDeleted: 250, retentionDrained: true })
    assert.deepEqual(limits, [100, 100, 100])
    assert.lengthOf(f.store.events, 0)
  })

  test('rejects invalid batch size and invalid clock values', async ({ assert }) => {
    const f = fixture()
    for (const batchSize of [0, MAX_PRUNE_BATCH_SIZE + 1, 1.5])
      await assert.rejects(
        () => pruneMasquerade(f.config, f.dependencies, { batchSize }),
        InvalidArgumentsException
      )
    await assert.rejects(
      () => pruneMasquerade(f.config, { ...f.dependencies, clock: () => new Date(Number.NaN) }),
      errors.E_MASQUERADE_CLOCK_INVALID
    )
  })

  test('a CAS conflict skips expiry without emitting a transition', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const before = await f.store.read(f.owner)
    f.observed.length = 0
    f.state.now += 901_000
    f.store.compareAndSet = async () => ({ status: 'conflict' })
    assert.deepEqual(await pruneMasquerade(f.config, f.dependencies), {
      expired: 0,
      eventsDeleted: 0,
      retentionDrained: true,
    })
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.lengthOf(f.store.events, 1)
    assert.deepEqual(f.observed, [])
  })

  test('an uncertain expiry commit reports a safe diagnostic without emitting success or compensating', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.state.now += 901_000
    f.observed.length = 0
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    f.store.compareAndSet = async (input) => {
      await compareAndSet(input)
      return { status: 'indeterminate', transitionId: input.event.id }
    }
    const error = await pruneMasquerade(f.config, f.dependencies).catch((caught: unknown) => caught)
    assert.instanceOf(error, errors.E_MASQUERADE_PRUNE_PROGRESS)
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).code,
      'E_MASQUERADE_UNAVAILABLE'
    )
    assert.equal(
      (error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).phase,
      'expiry_commit'
    )
    assert.deepEqual((error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).completed, {
      expired: 0,
      eventsDeleted: 0,
    })
    assert.isTrue((error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>).indeterminate)
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
    assert.deepEqual(
      f.store.events.map((event) => event.kind),
      ['started', 'expired']
    )
    assert.deepEqual(f.diagnostics, [
      {
        category: 'store',
        operation: 'compare_and_set',
        code: 'E_MASQUERADE_UNAVAILABLE',
        transitionId: f.store.events[1].id,
      },
    ])
  })

  for (const [corruption, expectedPhase, expectedCause] of [
    ['candidate', 'malformed_candidate', errors.E_MASQUERADE_INVALID_TRANSITION],
    ['read', 'malformed_row', errors.E_MASQUERADE_INVALID_MODE_ROW],
  ] as const) {
    test(`an invalid ${corruption} row does not block the rest of the expiry batch`, async ({
      assert,
    }) => {
      const f = fixture()
      const service = await f.create()
      await f.start(service)
      await f.start(service, { actorId: 'c' })
      f.state.now += 901_000
      const candidates = await f.store.expiredBatch({
        now: new Date(f.state.now).toISOString(),
        limit: 2,
      })
      const corrupt = { ...candidates[0], revisionNonce: 'broken' }
      const read = f.store.read.bind(f.store)
      if (corruption === 'candidate') f.store.expiredBatch = async () => [corrupt, candidates[1]]
      else
        f.store.read = async (owner) => (owner.actorId === corrupt.actorId ? corrupt : read(owner))
      const failure = await pruneMasquerade(f.config, f.dependencies).catch(
        (cause: unknown) => cause
      )
      assert.instanceOf(failure, errors.E_MASQUERADE_PRUNE_PROGRESS)
      const progress = failure as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>
      assert.equal(progress.phase, expectedPhase)
      assert.instanceOf(progress.cause, expectedCause)
      assert.deepEqual(progress.completed, { expired: 1, eventsDeleted: 0 })
      const persisted = await read(candidates[1])
      assert.equal(persisted?.state, 'idle')
    })
  }

  test('Lucid expiry with a one-row batch reaches the healthy row after a corrupt first row', async ({
    assert,
  }) => {
    const sql = await sqlFixture()
    try {
      const f = fixture()
      const older = transition(1, 'bruce-wayne')
      const newer = transition(1, 'diana-prince')
      await sql.store.compareAndSet(older)
      await sql.store.compareAndSet(newer)
      await sql.client.from('masquerade_modes').where('actor_id', older.owner.actorId).update({
        revision_nonce: 'malformed',
      })
      const config = { ...f.config, store: async () => sql.store }
      const result = await pruneMasquerade(config, f.dependencies, {
        now: new Date('2027-01-01T00:00:00.000Z'),
        batchSize: 1,
      })
      assert.deepEqual(result, { expired: 1, eventsDeleted: 0, retentionDrained: true })
      const healthy = await sql.store.read(newer.owner)
      assert.equal(healthy?.state, 'idle')
      const untouched = await sql.client
        .from('masquerade_modes')
        .where('actor_id', older.owner.actorId)
        .first()
      assert.equal(untouched?.state, 'active')
      assert.equal(untouched?.revision_nonce, 'malformed')
    } finally {
      await sql.cleanup()
    }
  })

  test('Lucid filters unadvanceable rows before limiting the expiry batch', async ({ assert }) => {
    const sql = await sqlFixture()
    try {
      const exhausted = transition(1, 'bruce-wayne')
      const healthy = transition(1, 'diana-prince')
      const ahead = transition(1, 'peter-parker')
      for (const candidate of [exhausted, healthy, ahead]) await sql.store.compareAndSet(candidate)
      await sql.client.from('masquerade_modes').where('actor_id', exhausted.owner.actorId).update({
        revision: Number.MAX_SAFE_INTEGER,
      })
      await sql.client.from('masquerade_modes').where('actor_id', ahead.owner.actorId).update({
        updated_at: '2028-01-01T00:00:00.000Z',
      })

      const now = '2027-01-01T00:00:00.000Z'
      const candidates = await sql.store.expiredBatch({ now, limit: 3 })
      assert.deepEqual(
        candidates.map(({ actorId }) => actorId),
        [healthy.owner.actorId]
      )
      const f = fixture()
      const config = { ...f.config, store: async () => sql.store }
      assert.deepEqual(
        await pruneMasquerade(config, f.dependencies, { now: new Date(now), batchSize: 1 }),
        {
          expired: 1,
          eventsDeleted: 0,
          retentionDrained: true,
        }
      )
      const cleared = await sql.store.read(healthy.owner)
      const saturated = await sql.store.read(exhausted.owner)
      const future = await sql.store.read(ahead.owner)
      assert.equal(cleared?.state, 'idle')
      assert.equal(saturated?.revision, Number.MAX_SAFE_INTEGER)
      assert.equal(future?.state, 'active')
    } finally {
      await sql.cleanup()
    }
  })

  test('Lucid bounds the raw lookahead for malformed expired rows', async ({ assert }) => {
    const sql = await sqlFixture()
    try {
      const corrupt = buildModeRecord(transition(1, 'bruce-wayne').next, null)
      const valid = transition(1, 'diana-prince')
      await sql.store.compareAndSet(valid)
      // Chunk the fixture to stay below both dialects' query parameter limits.
      const chunk = 25
      for (let start = 0; start < MAX_PRUNE_BATCH_SIZE; start += chunk) {
        const batch = Array.from(
          { length: Math.min(chunk, MAX_PRUNE_BATCH_SIZE - start) },
          (_, offset) => ({
            ...corrupt,
            actor_id: `bruce-wayne-${String(start + offset).padStart(4, '0')}`,
            revision_nonce: 'malformed',
          })
        )
        await sql.client.knexQuery().table('masquerade_modes').insert(batch)
      }

      const knex = sql.client.getWriteClient()
      let scanned = 0
      const record = (rows: unknown[]) => {
        scanned += rows.length
      }
      knex.on('query-response', record)
      try {
        const candidates = await sql.store.expiredBatch({
          now: '2027-01-01T00:00:00.000Z',
          limit: 1,
        })
        assert.equal(scanned, MAX_PRUNE_BATCH_SIZE)
        assert.deepEqual(candidates, [])
      } finally {
        knex.removeListener('query-response', record)
      }
    } finally {
      await sql.cleanup()
    }
  })

  test('a row that blocks expiry does not block event retention', async ({ assert }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    const service = await f.create()
    await f.start(service)
    f.state.now += 2 * 86_400_000
    f.store.expiredBatch = async () => {
      throw new Error('malformed row')
    }
    assert.equal(
      await errorCode(() => pruneMasquerade(f.config, f.dependencies)),
      'E_MASQUERADE_UNAVAILABLE'
    )
    assert.lengthOf(f.store.events, 0)
  })

  test('refuses a clock beyond year 9999, where instants no longer compare as text', async ({
    assert,
  }) => {
    const f = fixture()
    await f.create()
    assert.equal(
      await errorCode(() =>
        pruneMasquerade(f.config, f.dependencies, { now: new Date('+010000-01-01T00:00:00Z') })
      ),
      'E_MASQUERADE_UNAVAILABLE'
    )
  })

  test('revision exhaustion rejects expiry without changing its row or audit', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.state.now += 901_000
    const read = f.store.read.bind(f.store)
    const exhausted = { ...(await read(f.owner))!, revision: Number.MAX_SAFE_INTEGER }
    f.store.read = async () => exhausted
    f.store.expiredBatch = async () => [exhausted]
    f.observed.length = 0
    const failure = await pruneMasquerade(f.config, f.dependencies).catch((cause: unknown) => cause)
    assert.instanceOf(failure, errors.E_MASQUERADE_PRUNE_PROGRESS)
    const progress = failure as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>
    assert.equal(progress.code, 'E_MASQUERADE_UNAVAILABLE')
    assert.equal(progress.phase, 'unadvanceable_row')
    assert.instanceOf(progress.cause, errors.E_MASQUERADE_INVALID_TRANSITION)
    const row = await read(f.owner)
    assert.equal(row?.revision, 1)
    assert.lengthOf(f.store.events, 1)
    assert.deepEqual(f.observed, [])
  })
})
