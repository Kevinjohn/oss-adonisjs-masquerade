import { test } from '@japa/runner'
import { rejects } from 'node:assert/strict'
import { createMasqueradeService } from '../index.ts'
import { fixture } from './helpers/core.ts'
import { LucidControlStore } from '../src/stores/lucid.ts'
import { endingTransition, sqlFixture, transition } from './helpers/sql_store.ts'

test('a post-commit pool hook fault retires the store, which the service reopens over the live host pool', async ({
  assert,
}) => {
  // A second checkout lets a regressed service finish its denial write before cleanup.
  const f = await sqlFixture({ poolMax: 2 })
  const core = fixture()
  const knex = f.second.getWriteClient()
  const { client } = knex
  const pool = client.pool
  if (!pool || !('on' in pool)) throw new Error('Expected a Knex-owned pool')
  const originalLogError = client.logger.error
  const messages: string[] = []
  const request = { actorId: 'a' }
  let checkout: unknown
  let opens = 0
  const failRelease = (connection: unknown) => {
    pool.removeListener('release', failRelease)
    checkout = connection
    // Tarn 3.1.2 reads `.stack` while logging listener failures.
    throw null
  }
  const installReleaseFault = (query: { sql: string }) => {
    if (/^COMMIT\b/i.test(query.sql)) pool.on('release', failRelease)
  }
  try {
    const service = await createMasqueradeService(
      {
        ...core.config,
        store: async () => {
          opens++
          return new LucidControlStore(f.second)
        },
      },
      core.dependencies
    )
    const idle = await service.status(request)
    client.logger.error = (message: string) => {
      messages.push(message)
    }
    knex.on('query', installReleaseFault)

    const started = await service.start(request, {
      targetId: 'b',
      expectedContext: idle.contextToken,
    })
    assert.isTrue(started.isMasquerading)
    assert.isDefined(checkout)
    const committed = await f.store.read({ namespace: 'test', actorId: 'a', actorIncarnation: 'a' })
    assert.equal(committed?.state, 'active')
    const events = await f.client.from('masquerade_events').select('kind')
    assert.deepEqual(events, [{ kind: 'started' }])
    assert.deepEqual(core.diagnostics, [])
    assert.deepEqual(messages, [], 'the store must not log through Knex')
    await assert.rejects(() => service.status(request), 'Masquerade is unavailable')
    assert.isFalse(pool.destroyed, 'a release-only failure must leave the host pool live')
    const hostRows = await f.second.from('masquerade_modes').select('state')
    assert.deepEqual(hostRows, [{ state: 'active' }])
    // The 503 was the retired adapter; the next request reads through a fresh one.
    const reopened = await service.status(request)
    assert.isTrue(reopened.isMasquerading)
    assert.equal(opens, 2)
  } finally {
    pool.removeListener('release', failRelease)
    knex.removeListener('query', installReleaseFault)
    client.logger.error = originalLogError
    if (checkout !== undefined) pool.release(checkout)
    await f.cleanup()
  }
})

if (process.env.DB_CLIENT === 'pg') {
  test('a real PostgreSQL deferred constraint rejects COMMIT and never reports applied', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    try {
      await f.client.schema.createTable('permitted_events', (table) =>
        table.string('id', 36).primary()
      )
      await f.client.rawQuery(
        'ALTER TABLE masquerade_events ADD CONSTRAINT permitted_event FOREIGN KEY (id) REFERENCES permitted_events(id) DEFERRABLE INITIALLY DEFERRED'
      )
      const a = transition()
      await rejects(() => f.store.compareAndSet(a), {
        code: '23503',
        constraint: 'permitted_event',
      })
      assert.isNull(await f.other.read(a.owner))
      assert.lengthOf(await f.second.from('masquerade_events'), 0)
      await f.client.rawQuery('ALTER TABLE masquerade_events DROP CONSTRAINT permitted_event')
      assert.deepEqual(await f.store.compareAndSet(a), {
        status: 'applied',
        transitionId: a.event.id,
      })
      assert.deepEqual(await f.other.read(a.owner), a.next)
    } finally {
      await f.client
        .rawQuery('ALTER TABLE masquerade_events DROP CONSTRAINT IF EXISTS permitted_event')
        .catch(() => {})
      await f.client.schema.dropTableIfExists('permitted_events').catch(() => {})
      await f.cleanup()
    }
  })
  test('a PostgreSQL backend lost mid-transaction retires its connection, not the store or pool', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    const blocker = await f.client.transaction()
    try {
      await blocker.rawQuery('LOCK TABLE masquerade_modes IN ACCESS EXCLUSIVE MODE')
      const a = transition()
      const pending = f.other.compareAndSet(a)
      pending.catch(() => {})
      // Wait for the CAS backend to queue behind the lock, then terminate it mid-transaction.
      let pids: number[] = []
      for (let attempt = 0; attempt < 100 && pids.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const waiting = await blocker.rawQuery(
          'select pid from pg_locks where not granted and pid <> pg_backend_pid()'
        )
        pids = waiting.rows.map((row: { pid: number }) => row.pid)
      }
      assert.isNotEmpty(pids)
      for (const pid of pids) await blocker.rawQuery('select pg_terminate_backend(?)', [pid])
      await assert.rejects(() => pending, /terminating connection due to administrator command/i)
      await blocker.rollback()
      assert.isNull(await f.other.read(a.owner))
      assert.deepEqual(await f.other.compareAndSet(a), {
        status: 'applied',
        transitionId: a.event.id,
      })
      assert.deepEqual(await f.store.read(a.owner), a.next)
    } finally {
      if (!blocker.isCompleted) await blocker.rollback()
      await f.cleanup()
    }
  }).timeout(10_000)
  test('a PostgreSQL serialization failure under REPEATABLE READ is a CAS conflict', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    const a = transition()
    assert.deepEqual(await f.store.compareAndSet(a), {
      status: 'applied',
      transitionId: a.event.id,
    })
    const blocker = await f.client.transaction()
    try {
      await f.second.rawQuery(
        'SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL REPEATABLE READ'
      )
      await blocker
        .from('masquerade_modes')
        .where('actor_id', a.owner.actorId)
        .update({ revision_nonce: 'b'.repeat(32) })
      const pending = f.other.compareAndSet(endingTransition(a.next))
      pending.catch(() => {})
      for (let attempt = 0; attempt < 100; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const waiting = await blocker.rawQuery(
          'select pid from pg_locks where not granted and pid <> pg_backend_pid()'
        )
        if (waiting.rows.length > 0) break
      }
      await blocker.commit()
      assert.deepEqual(await pending, { status: 'conflict' })
      assert.equal((await f.store.read(a.owner))!.revisionNonce, 'b'.repeat(32))
    } finally {
      if (!blocker.isCompleted) await blocker.rollback()
      await f.cleanup()
    }
  }).timeout(10_000)
} else {
  test('a real SQLite reader lock rejects writer COMMIT and cleans native transaction before reuse', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    const reader = await f.client.transaction()
    try {
      await reader.from('masquerade_modes')
      const a = transition()
      const store = new LucidControlStore(f.second, { sqliteBusyRetries: 0 })
      await assert.rejects(() => store.compareAndSet(a), /SQLITE_BUSY|database is locked/i)
      assert.lengthOf(await reader.from('masquerade_modes'), 0)
      assert.lengthOf(await reader.from('masquerade_events'), 0)
      await reader.rollback()
      assert.deepEqual(await store.compareAndSet(a), {
        status: 'applied',
        transitionId: a.event.id,
      })
      assert.deepEqual(await f.store.read(a.owner), a.next)
      assert.lengthOf(await f.client.from('masquerade_events'), 1)
    } finally {
      if (!reader.isCompleted) await reader.rollback()
      // Ensure an intentionally broken adapter cannot leave the fixture locked.
      await Promise.resolve()
        .then(() => f.second.rawQuery('ROLLBACK'))
        .catch(() => {})
      await f.cleanup()
    }
  })
  test('SQLite failed cleanup retires the shared pool before a dirty connection can be reused', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    const reader = await f.client.transaction()
    let shutdown: Promise<void> | undefined
    try {
      await reader.from('masquerade_modes')
      const knex = f.second.getWriteClient()
      const pool = knex.client.pool
      if (!pool) throw new Error('Expected the SQLite Knex pool')
      const pinned = new Proxy(knex, {
        get(target, property, receiver) {
          if (property === 'raw')
            return (sql: string) => {
              if (sql === 'ROLLBACK') throw new Error('native rollback connection failure')
              return target.raw(sql)
            }
          if (property === 'destroy')
            return () => {
              shutdown = target.destroy()
              return shutdown
            }
          return Reflect.get(target, property, receiver)
        },
      })
      const store = new LucidControlStore(
        {
          dialect: f.second.dialect,
          mode: f.second.mode,
          isTransaction: false,
          knexQuery: f.second.knexQuery.bind(f.second),
          getWriteClient: () => pinned,
        },
        { sqliteBusyRetries: 0 }
      )
      const a = transition()
      await assert.rejects(() => store.compareAndSet(a), 'native rollback connection failure')
      await reader.rollback()
      if (shutdown) await shutdown
      await assert.rejects(() => store.read(a.owner), 'Masquerade is unavailable')
      assert.isTrue(pool.destroyed, 'cleanup retires the shared Knex pool')
      assert.isNull(await f.store.read(a.owner))
      assert.lengthOf(await f.client.from('masquerade_events'), 0)
    } finally {
      if (!reader.isCompleted) await reader.rollback()
      if (shutdown) await shutdown
      await Promise.resolve()
        .then(() => f.second.rawQuery('ROLLBACK'))
        .catch(() => {})
      await f.cleanup()
    }
  })
  test('a real SQLite busy COMMIT safely retries after native rollback with the same transition ID', async ({
    assert,
  }) => {
    const f = await sqlFixture()
    const reader = await f.client.transaction()
    let unlock: Promise<unknown> | undefined
    const busyCodes: string[] = []
    f.second
      .getWriteClient()
      .on('query-error', (error: { code?: string }, query: { sql: string }) => {
        if (/^COMMIT/i.test(query.sql)) {
          busyCodes.push(error.code ?? '')
          unlock = reader.rollback().then(
            () => undefined,
            (failure: unknown) => failure
          )
        }
      })
    try {
      await reader.from('masquerade_modes')
      const a = transition()
      const store = new LucidControlStore(f.second, { sqliteBusyRetries: 2, sqliteBusyDelayMs: 10 })
      assert.deepEqual(await store.compareAndSet(a), {
        status: 'applied',
        transitionId: a.event.id,
      })
      assert.isUndefined(await unlock)
      assert.deepEqual(busyCodes, ['SQLITE_BUSY'])
      assert.deepEqual(await f.store.read(a.owner), a.next)
      const events = await f.client.from('masquerade_events')
      assert.deepEqual(
        events.map((event) => event.id),
        [a.event.id]
      )
    } finally {
      if (!reader.isCompleted) await reader.rollback()
      await Promise.resolve()
        .then(() => f.second.rawQuery('ROLLBACK'))
        .catch(() => {})
      await f.cleanup()
    }
  })
}

test('rejects externally managed Knex pools before persistence', async ({ assert }) => {
  const f = await sqlFixture()
  try {
    const knex = f.client.getWriteClient()
    const external = new Proxy(knex, {
      get(target, property, receiver) {
        if (property === 'client')
          return new Proxy(target.client, {
            get(client, key, clientReceiver) {
              if (key === 'config') return { ...client.config, connectionPool: {} }
              return Reflect.get(client, key, clientReceiver)
            },
          })
        return Reflect.get(target, property, receiver)
      },
    })
    assert.throws(
      () =>
        new LucidControlStore({
          dialect: f.client.dialect,
          mode: f.client.mode,
          isTransaction: false,
          knexQuery: f.client.knexQuery.bind(f.client),
          getWriteClient: () => external,
        }),
      'Invalid masquerade configuration'
    )
    assert.lengthOf(await f.client.from('masquerade_modes'), 0)
  } finally {
    await f.cleanup()
  }
})

if (process.env.DB_CLIENT !== 'pg') {
  test('cleanup quarantine returns while another checkout awaits the failed CAS', async ({
    assert,
  }) => {
    const f = await sqlFixture({ poolMax: 2 })
    const reader = await f.client.transaction()
    const knex = f.second.getWriteClient()
    const unrelated = await knex.client.acquireConnection()
    const writer = await knex.client.acquireConnection()
    await knex.raw('PRAGMA busy_timeout = 5').connection(writer)
    await knex.client.releaseConnection(writer)
    let shutdown: Promise<void> | undefined
    let operation: Promise<unknown> | undefined
    const retired = new Proxy(knex, {
      get(target, property, receiver) {
        if (property === 'raw')
          return (sql: string) => {
            if (sql === 'ROLLBACK') throw new Error('native rollback connection failure')
            return target.raw(sql)
          }
        if (property === 'destroy')
          return () => {
            shutdown = target.destroy()
            return shutdown
          }
        return Reflect.get(target, property, receiver)
      },
    })
    try {
      await reader.from('masquerade_modes')
      const store = new LucidControlStore(
        {
          dialect: f.second.dialect,
          mode: f.second.mode,
          isTransaction: false,
          knexQuery: f.second.knexQuery.bind(f.second),
          getWriteClient: () => retired,
        },
        { sqliteBusyRetries: 0 }
      )
      operation = store.compareAndSet(transition()).then(
        () => 'applied',
        (error: unknown) => error
      )
      const result = await Promise.race([
        operation,
        new Promise((resolve) => setTimeout(() => resolve('blocked'), 1000)),
      ])
      assert.instanceOf(result, Error)
      assert.equal((result as Error).message, 'native rollback connection failure')
      const nextCheckout = knex.client.acquireConnection().then(
        async (connection: unknown) => {
          await knex.client.releaseConnection(connection)
          return 'acquired'
        },
        () => 'rejected'
      )
      assert.equal(
        await Promise.race([
          nextCheckout,
          new Promise((resolve) => setTimeout(() => resolve('blocked'), 10)),
        ]),
        'blocked'
      )
      let drained = false
      shutdown!.then(
        () => {
          drained = true
        },
        () => {
          drained = true
        }
      )
      await Promise.resolve()
      assert.isFalse(drained)
    } finally {
      await knex.client.releaseConnection(unrelated)
      if (shutdown) await shutdown
      if (operation) await operation
      if (!reader.isCompleted) await reader.rollback()
      await f.cleanup()
    }
  })
}
