import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { createMasqueradeService, errors } from '../index.ts'
import {
  ControlStoreLifetime,
  openedControlStore,
  STORE_REOPEN_INTERVAL_MS,
} from '../src/control_store_lifetime.ts'
import { pruneMasquerade } from '../src/prune.ts'
import type { ControlStoreOpener } from '../src/control_store.ts'
import { LucidControlStore } from '../src/stores/lucid.ts'
import { createMasqueradeEventsTableV1, createMasqueradeModesTableV1 } from '../src/stores/lucid.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { RequestControlStore } from '../src/types.ts'
import { fixture } from './helpers/core.ts'
import { sqlFixture } from './helpers/sql_store.ts'

/** A factory whose stores fail every read while `failing` is set. */
function stores() {
  const state = { opens: 0, failing: false, failOpen: false, created: [] as RequestControlStore[] }
  const memory = new MemoryControlStore()
  const factory = async (): Promise<RequestControlStore> => {
    state.opens++
    if (state.failOpen) throw new Error('Peter Parker database unavailable')
    const store: RequestControlStore = {
      testOnly: true,
      read: async (owner) => {
        if (state.failing) throw new Error('Peter Parker connection lost')
        return memory.read(owner)
      },
      compareAndSet: (input) => memory.compareAndSet(input),
      recordControlOutcome: (event) => memory.recordControlOutcome(event),
    }
    state.created.push(store)
    return store
  }
  return { state, factory }
}

const owner = { namespace: 'test', actorId: 'a', actorIncarnation: 'a' }

test.group('control store lifetime', () => {
  test('a failed operation reopens the store for the next operation, not the failed one', async ({
    assert,
  }) => {
    const { state, factory } = stores()
    const lifetime = await ControlStoreLifetime.open(factory, 'test', ['read'], () => 0)
    state.failing = true
    await assert.rejects(
      () => lifetime.run((store) => store.read(owner)),
      Error,
      /Peter Parker connection lost/
    )
    assert.equal(state.opens, 1, 'the failed operation is not retried')
    state.failing = false
    assert.isNull(await lifetime.run((store) => store.read(owner)))
    assert.equal(state.opens, 2)
    assert.strictEqual(await lifetime.current(), state.created[1])
    assert.isNull(await lifetime.run((store) => store.read(owner)))
    assert.equal(state.opens, 2, 'a healthy store is kept')
  })

  test('concurrent operations share one reopen, and reopens start at most once per interval', async ({
    assert,
  }) => {
    const { state, factory } = stores()
    let now = 0
    const lifetime = await ControlStoreLifetime.open(factory, 'test', ['read'], () => now)
    state.failing = true
    await assert.rejects(
      () => lifetime.run((store) => store.read(owner)),
      Error,
      /Peter Parker connection lost/
    )
    const [first, second] = await Promise.all([lifetime.current(), lifetime.current()])
    assert.strictEqual(first, second)
    assert.equal(state.opens, 2)
    await assert.rejects(
      () => lifetime.run((store) => store.read(owner)),
      Error,
      /Peter Parker connection lost/
    )
    now += STORE_REOPEN_INTERVAL_MS - 1
    assert.strictEqual(await lifetime.current(), state.created[1], 'too soon to reopen')
    assert.equal(state.opens, 2)
    now += 1
    state.failing = false
    assert.isNull(await lifetime.run((store) => store.read(owner)))
    assert.equal(state.opens, 3)
  })

  test('a failed reopen rejects as an outage and is attempted again after the interval', async ({
    assert,
  }) => {
    const { state, factory } = stores()
    let now = 0
    const lifetime = await ControlStoreLifetime.open(factory, 'test', ['read'], () => now)
    state.failing = true
    state.failOpen = true
    await assert.rejects(
      () => lifetime.run((store) => store.read(owner)),
      Error,
      /Peter Parker connection lost/
    )
    await assert.rejects(
      () => lifetime.current(),
      // The factory's own error is not exposed.
      'Masquerade is unavailable'
    )
    now += STORE_REOPEN_INTERVAL_MS
    state.failing = false
    state.failOpen = false
    assert.isNull(await lifetime.run((store) => store.read(owner)))
    assert.equal(state.opens, 3)
  })

  test('a refused input and a failure on a replaced store do not reopen', async ({ assert }) => {
    const { state, factory } = stores()
    const lifetime = await ControlStoreLifetime.open(factory, 'test', ['read'], () => 0)
    await assert.rejects(
      () => lifetime.run(() => Promise.reject(new errors.E_MASQUERADE_INVALID_TRANSITION())),
      errors.E_MASQUERADE_INVALID_TRANSITION
    )
    await assert.rejects(
      () => lifetime.run(() => Promise.reject(new InvalidArgumentsException('Diana Prince'))),
      InvalidArgumentsException
    )
    assert.strictEqual(await lifetime.current(), state.created[0])
    const pending = Promise.withResolvers<never>()
    const stale = lifetime.run(() => pending.promise)
    state.failing = true
    await assert.rejects(
      () => lifetime.run((store) => store.read(owner)),
      Error,
      /Peter Parker connection lost/
    )
    state.failing = false
    await lifetime.current()
    pending.reject(new Error('stale failure'))
    await assert.rejects(() => stale, Error, /stale failure/)
    assert.strictEqual(await lifetime.current(), state.created[1])
    assert.equal(state.opens, 2)
  })

  test('the service answers 503 once, then serves through a reopened store', async ({ assert }) => {
    const f = fixture()
    const { state, factory } = stores()
    const service = await createMasqueradeService({ ...f.config, store: factory }, f.dependencies)
    state.failing = true
    await assert.rejects(() => service.status({}), 'Masquerade is unavailable')
    state.failing = false
    const view = await service.status({})
    assert.isFalse(view.isMasquerading)
    assert.equal(state.opens, 2)
  })

  test('a Lucid store recovers after the host closes and reconnects its connection', async ({
    assert,
  }) => {
    const f = await sqlFixture({ createTables: false })
    const core = fixture()
    let opens = 0
    try {
      await f.second.schema.createTable('masquerade_modes', createMasqueradeModesTableV1)
      await f.second.schema.createTable('masquerade_events', createMasqueradeEventsTableV1)
      const service = await createMasqueradeService(
        {
          ...core.config,
          store: async () => {
            opens++
            return new LucidControlStore(f.db.connection())
          },
        },
        core.dependencies
      )
      const idle = await service.status({})
      await f.db.manager.close('test')
      await assert.rejects(() => service.status({}), 'Masquerade is unavailable')
      const view = await service.status({})
      assert.equal(view.contextToken, idle.contextToken)
      assert.equal(opens, 2)
    } finally {
      await f.second.schema.dropTableIfExists('masquerade_events')
      await f.second.schema.dropTableIfExists('masquerade_modes')
      await f.cleanup()
    }
  })

  test('a failed prune on the lent store reopens it for the next prune', async ({ assert }) => {
    const f = fixture()
    let opens = 0
    const service = await createMasqueradeService(
      {
        ...f.config,
        store: async () => {
          const store = new MemoryControlStore()
          if (++opens === 1) {
            store.expiredBatch = async () => {
              throw new Error('Peter Parker connection closed')
            }
          }
          return Object.freeze(store)
        },
      },
      f.dependencies
    )
    const lender = service as unknown as { [openedControlStore]: ControlStoreOpener }
    const openStore: ControlStoreOpener = (required) => lender[openedControlStore](required)
    const prune = () => pruneMasquerade(f.config, { ...f.dependencies, openStore })
    await assert.rejects(prune, errors.E_MASQUERADE_PRUNE_PROGRESS)
    assert.equal(opens, 1)
    assert.deepEqual(await prune(), { expired: 0, eventsDeleted: 0, retentionDrained: true })
    assert.equal(opens, 2)
  })
})
