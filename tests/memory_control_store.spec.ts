import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { controlStoreConformance, MemoryControlStore } from '../src/testing/main.ts'
import type { TransitionEvent } from '../src/types.ts'
import { fixture } from './helpers/core.ts'
import { endingTransition, transition } from './helpers/sql_store.ts'

test('memory store satisfies exported isolated ControlStore conformance', async () => {
  await controlStoreConformance.assert(async () => new MemoryControlStore(), {
    seed: async (store, row) => (store as MemoryControlStore).seed(row),
  })
})

test('memory active batches exclude and report a saturated revision as Lucid does', async ({
  assert,
}) => {
  const store = new MemoryControlStore()
  const live = transition()
  await store.compareAndSet(live)
  const saturated = transition()
  store.seed({
    ...saturated.next,
    revision: Number.MAX_SAFE_INTEGER,
    updatedAt: '2025-12-31T23:59:59.999Z',
  })
  const skipped: unknown[] = []
  assert.deepEqual(
    await store.activeBatch({ limit: 1, onSkipped: (owner) => skipped.push(owner) }),
    [live.next]
  )
  assert.deepEqual(skipped, [saturated.owner])
})

test('memory CAS clones inputs/outputs, commits one event and preserves row on event serialization failure', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const row = (await f.store.read(f.owner))!
  if (row.state !== 'active') throw new Error('Expected an active row')
  const event = f.store.events[0] as TransitionEvent
  const end = endingTransition(row)
  await assert.rejects(
    () =>
      f.store.compareAndSet({
        ...end,
        event: { ...end.event, invalid: () => {} } as never,
      }),
    Error,
    /could not be cloned|DataCloneError/i
  )
  assert.deepEqual(await f.store.read(f.owner), row)
  assert.lengthOf(f.store.events, 1)
  row.revision = 20
  event.revision = 20
  assert.equal((await f.store.read(f.owner))!.revision, 1)
  assert.equal(f.store.events[0].revision, 1)
})

test('memory CAS rejects transition identity and projection mismatches without mutation', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const row = (await f.store.read(f.owner))!
  if (row.state !== 'active') throw new Error('Expected an active row')
  const end = endingTransition(row)
  const attempts = [
    { ...end, next: { ...end.next, actorId: 'other' } },
    { ...end, next: { ...end.next, lastTransitionId: '00000000-0000-4000-8000-000000000001' } },
    { ...end, event: { ...end.event, id: '00000000-0000-4000-8000-000000000002' } },
    { ...end, event: { ...end.event, modeId: '00000000-0000-4000-8000-000000000003' } },
    { ...end, event: { ...end.event, targetId: 'different' } },
  ]
  for (const attempt of attempts) {
    await assert.rejects(() => f.store.compareAndSet(attempt), 'Masquerade is unavailable')
    assert.deepEqual(await f.store.read(f.owner), row)
    assert.lengthOf(f.store.events, 1)
  }
})

test('expiry batches are bounded snapshots and event pruning never deletes mode rows', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  if (!active.isMasquerading) throw new Error('Expected active')
  assert.deepEqual(await f.store.expiredBatch({ now: active.startedAt, limit: 10 }), [])
  const batch = await f.store.expiredBatch({ now: active.expiresAt, limit: 1 })
  assert.lengthOf(batch, 1)
  batch[0].revision = 42
  assert.equal((await f.store.read(f.owner))!.revision, 1)
  assert.equal(await f.store.pruneEvents({ before: '2027-01-01T00:00:00.000Z', limit: 1 }), 1)
  assert.equal((await f.store.read(f.owner))!.revision, 1)
})

test('memory CAS rejects a malformed row as the Lucid store does', async ({ assert }) => {
  const f = fixture()
  await f.start(await f.create())
  const row = (await f.store.read(f.owner))!
  const event = f.store.events[0] as TransitionEvent
  for (const change of [{ state: 'bogus' }, { revisionNonce: 'x' }])
    await assert.rejects(
      () =>
        f.store.compareAndSet({
          owner: f.owner,
          expected: 1,
          next: { ...row, revision: 2, ...change } as never,
          event: { ...event, id: row.lastTransitionId, revision: 2 },
        }),
      errors.E_MASQUERADE_INVALID_MODE_ROW
    )
  assert.deepEqual(await f.store.read(f.owner), row)
})

test('memory store rejects duplicate retained event IDs without changing row or revision', async ({
  assert,
}) => {
  const f = fixture()
  await f.start(await f.create())
  const row = (await f.store.read(f.owner))!
  if (row.state !== 'active') throw new Error('Expected an active row')
  const event = f.store.events[0] as TransitionEvent
  const outcome = {
    namespace: event.namespace,
    actorId: event.actorId,
    actorIncarnation: event.actorIncarnation,
    id: event.id,
    at: event.at,
    revision: event.revision,
  }
  await assert.rejects(
    () => f.store.recordControlOutcome({ ...outcome, kind: 'control_noop', outcomeCode: 'idle' }),
    Error,
    /Duplicate audit event ID/
  )
  assert.lengthOf(f.store.events, 1)
  const end = endingTransition(row)
  const duplicate = {
    ...end,
    next: { ...end.next, lastTransitionId: event.id },
    event: { ...end.event, id: event.id },
  }
  await assert.rejects(() => f.store.compareAndSet(duplicate), Error, /Duplicate audit event ID/)
  assert.deepEqual(await f.store.read(f.owner), row)
  assert.lengthOf(f.store.events, 1)
  assert.equal(await f.store.pruneEvents({ before: '2027-01-01T00:00:00.000Z', limit: 1 }), 1)
  assert.deepEqual(await f.store.compareAndSet(duplicate), {
    status: 'applied',
    transitionId: event.id,
  })
})

test('memory event pruning follows chronological order with an ID tie-breaker', async ({
  assert,
}) => {
  const { store, owner } = fixture()
  const dates = ['2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z']
  for (const [suffix, at] of [
    ['03', dates[0]],
    ['02', dates[1]],
    ['01', dates[1]],
  ]) {
    await store.recordControlOutcome({
      ...owner,
      id: `00000000-0000-4000-8000-0000000000${suffix}`,
      at,
      kind: 'control_noop',
      outcomeCode: 'idle',
      revision: 0,
    })
  }
  assert.equal(await store.pruneEvents({ before: dates[0], limit: 1 }), 1)
  assert.deepEqual(
    store.events.map(({ id }) => id.slice(-2)),
    ['03', '02']
  )
})

test('memory validates batch arguments and refuses unsupported host transactions', async ({
  assert,
}) => {
  const { store, owner } = fixture()
  const now = '2026-01-01T00:00:00.000Z'
  for (const operation of [
    () => store.activeBatch({ limit: 0 }),
    () => store.activeBatch({ limit: 1, activeAt: '2026-01-01T01:00:00.000+01:00' }),
    () => store.expiredBatch({ now, limit: 1.5 }),
    () => store.expiredBatch({ now: 'invalid', limit: 1 }),
    () => store.pruneEvents({ before: now, limit: Number.NaN }),
    () => store.pruneEvents({ before: 'invalid', limit: 1 }),
  ])
    await assert.rejects(operation, InvalidArgumentsException)
  await assert.rejects(
    () => store.readForUpdate(owner, {}),
    InvalidArgumentsException,
    'MemoryControlStore does not support host transactions'
  )
})

test('memory excludes expired rows whose updated time is still ahead of the pruning clock', async ({
  assert,
}) => {
  const { store } = fixture()
  const ahead = transition(1, 'bruce-wayne')
  const healthy = transition(1, 'diana-prince')
  ahead.next.updatedAt = '2028-01-01T00:00:00.000Z'
  ahead.event.at = ahead.next.updatedAt
  await store.compareAndSet(ahead)
  await store.compareAndSet(healthy)
  const rows = await store.expiredBatch({ now: '2027-01-01T00:00:00.000Z', limit: 2 })
  assert.deepEqual(
    rows.map(({ actorId }) => actorId),
    [healthy.owner.actorId]
  )
})
