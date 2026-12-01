import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { symbols } from '@adonisjs/auth'
import type { SessionUserProviderContract } from '@adonisjs/auth/types/session'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { test } from '@japa/runner'
import { createMasqueradeService } from '../index.ts'
import { sessionAuthority } from '../src/native/main.ts'
import { errorCode, fixture } from './helpers/core.ts'
import type { User } from './helpers/core.ts'
import { sqlFixture } from './helpers/sql_store.ts'

async function transactionFixture(cleanup: (fn: () => Promise<void>) => unknown) {
  const sql = await sqlFixture()
  cleanup(async () => {
    try {
      await sql.client.schema.dropTableIfExists('host_writes')
      await sql.client.schema.dropTableIfExists('host_accounts')
    } finally {
      await sql.cleanup()
    }
  })
  await sql.client.schema.createTable('host_writes', (table) => table.string('name').notNullable())
  await sql.client.schema.createTable('host_accounts', (table) => {
    table.string('id').primary()
    table.string('stamp').notNullable()
    table.string('incarnation').notNullable()
    table.string('privateData').notNullable()
  })
  const core = fixture()
  await sql.client.table('host_accounts').insert([...core.users.values()])
  const find = (id: string, client: QueryClientContract): Promise<User | undefined> =>
    client.from('host_accounts').where({ id }).first()
  const provider: SessionUserProviderContract<User> = {
    [symbols.PROVIDER_REAL_USER]: undefined as unknown as User,
    createUserForGuard: async (user) => ({ getId: () => user.id, getOriginal: () => user }),
    async findById(id) {
      const user = await find(String(id), sql.client)
      return user ? this.createUserForGuard(user) : null
    },
  }
  const native = sessionAuthority({
    namespace: core.owner.namespace,
    guard: 'web',
    provider,
    incarnation: (user) => user.incarnation,
    findByIdInTransaction: async (id, transaction) =>
      (await find(id, transaction as TransactionClientContract)) ?? null,
    isActive: (user) => user.privateData !== 'suspended',
    securityStamp: (user) => user.stamp,
  })
  const checkEdit = core.config.permissions.canEdit!
  core.config.permissions.canEdit = async (input) => {
    if (input.transaction) {
      const current = await find(input.actor.id, input.transaction as TransactionClientContract)
      if (current?.privateData === 'edit-disabled') return false
    }
    return checkEdit(input)
  }
  const create = (store = sql.store, authority = native.authority) =>
    createMasqueradeService(
      { ...core.config, authority, store: async () => store },
      core.dependencies
    )
  const service = await create()
  const active = await core.start(service, {}, 'edit')
  const request = {}
  const admission = await service.resolve(request)
  return { sql, core, create, service, active, request, admission }
}

test('a guarded business transaction rejects a stop committed on a separate connection', async ({
  assert,
  cleanup,
}) => {
  const { sql, create, service, active, request, admission } = await transactionFixture(cleanup)
  const control = await create(sql.other)
  const transactionStarted = Promise.withResolvers<void>()
  const stopFinished = Promise.withResolvers<void>()
  const pendingWrite = errorCode(() =>
    sql.client.transaction(async (trx) => {
      transactionStarted.resolve()
      await stopFinished.promise
      await service.assertActiveInTransaction(request, trx)
      await trx.table('host_writes').insert({ name: 'business write' })
    })
  )
  let writeOutcome: string
  try {
    await transactionStarted.promise
    const stopped = await control.stop({}, { expectedContext: active.contextToken })
    assert.isFalse(stopped.isMasquerading)
  } finally {
    stopFinished.resolve()
    writeOutcome = await pendingWrite
  }
  assert.equal(writeOutcome, 'E_MASQUERADE_CONTEXT_CHANGED')
  assert.deepEqual(await service.resolve(request), admission)
  assert.lengthOf(await sql.client.from('host_writes'), 0)
})

test('the guard holds the database lock until the transaction containing the business write commits', async ({
  assert,
  cleanup,
}) => {
  const { sql, create, service, active, request } = await transactionFixture(cleanup)
  await sql.client.transaction(async (trx) => {
    await service.assertActiveInTransaction(request, trx)
    const competingWrite = await errorCode(() =>
      sql.pg
        ? sql.second.from('masquerade_modes').where('actor_id', 'a').forUpdate().noWait().first()
        : sql.second.rawQuery('UPDATE masquerade_modes SET revision = revision WHERE 1 = 0')
    )
    assert.equal(competingWrite, sql.pg ? '55P03' : 'SQLITE_BUSY')
    await trx.table('host_writes').insert({ name: 'business write' })
  })
  assert.deepEqual(await sql.second.from('host_writes').select('name'), [
    { name: 'business write' },
  ])
  assert.deepEqual(await service.status({}), active)
  assert.lengthOf(await sql.client.from('masquerade_events'), 1)
  const control = await create(sql.other)
  const stopped = await control.stop({}, { expectedContext: active.contextToken })
  assert.isFalse(stopped.isMasquerading)
})

test('account inspection sees the host transaction and rejection rolls back its staged writes', async ({
  assert,
  cleanup,
}) => {
  const { sql, service, request, active } = await transactionFixture(cleanup)
  assert.equal(
    await errorCode(() =>
      sql.client.transaction(async (trx) => {
        await trx.table('host_writes').insert({ name: 'provisional write' })
        await trx.from('host_accounts').where('id', 'b').update({ stamp: 'changed-stamp' })
        await service.assertActiveInTransaction(request, trx)
      })
    ),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
  assert.lengthOf(await sql.second.from('host_writes'), 0)
  const target = await sql.second.from('host_accounts').where('id', 'b').first()
  assert.equal(target.stamp, 'secret-b')
  assert.deepEqual(await service.status({}), active)
})

test('the guard distinguishes invalid transactions from an unsupported authority', async ({
  assert,
  cleanup,
}) => {
  const { sql, core, create, service, request } = await transactionFixture(cleanup)
  const completed = await sql.client.transaction()
  await completed.rollback()
  const message = 'Masquerade requires a live transaction from the configured Lucid write client'
  for (const attempt of [
    () => sql.second.transaction((trx) => service.assertActiveInTransaction(request, trx)),
    () => service.assertActiveInTransaction(request, sql.client),
    () => service.assertActiveInTransaction(request, completed),
  ])
    await assert.rejects(attempt, InvalidArgumentsException, message)
  const unsupported = await create(sql.store, core.config.authority)
  await unsupported.resolve(request)
  assert.equal(
    await errorCode(() =>
      sql.client.transaction((trx) => unsupported.assertActiveInTransaction(request, trx))
    ),
    'E_MASQUERADE_UNAVAILABLE'
  )
})

test('a new mode for the same target cannot authorise an already admitted write', async ({
  assert,
  cleanup,
}) => {
  const { sql, core, create, service, active, request } = await transactionFixture(cleanup)
  const control = await create(sql.other)
  await control.stop({}, { expectedContext: active.contextToken })
  await core.start(control, {}, 'edit')
  assert.equal(
    await errorCode(() =>
      sql.client.transaction((trx) => service.assertActiveInTransaction(request, trx))
    ),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
})

test('the guard rechecks edit policy using the supplied transaction', async ({
  assert,
  cleanup,
}) => {
  const { sql, service, request } = await transactionFixture(cleanup)
  await sql.second.from('host_accounts').where('id', 'a').update({ privateData: 'edit-disabled' })
  assert.equal(
    await errorCode(() =>
      sql.client.transaction((trx) => service.assertActiveInTransaction(request, trx))
    ),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
})

test('the guard rejects at the fixed deadline even if it passed admission', async ({
  assert,
  cleanup,
}) => {
  const { sql, core, service, active, request } = await transactionFixture(cleanup)
  if (!active.isMasquerading) throw new Error('Expected the edit mode to start')
  core.state.now = Date.parse(active.expiresAt)
  assert.equal(
    await errorCode(() =>
      sql.client.transaction((trx) => service.assertActiveInTransaction(request, trx))
    ),
    'E_MASQUERADE_CONTEXT_CHANGED'
  )
})

test('the guard requires the same request to have been admitted with edit access', async ({
  assert,
  cleanup,
}) => {
  const { sql, core, service, active } = await transactionFixture(cleanup)
  await service.stop({}, { expectedContext: active.contextToken })
  const idleRequest = {}
  await service.resolve(idleRequest)
  await core.start(service, {}, 'view')
  const viewRequest = {}
  await service.resolve(viewRequest)
  await sql.client.transaction(async (trx) => {
    assert.equal(
      await errorCode(() => service.assertActiveInTransaction({}, trx)),
      'E_MASQUERADE_CONTEXT_CHANGED'
    )
    assert.equal(
      await errorCode(() => service.assertActiveInTransaction(idleRequest, trx)),
      'E_MASQUERADE_CONTEXT_CHANGED'
    )
    assert.equal(
      await errorCode(() => service.assertActiveInTransaction(viewRequest, trx)),
      'E_MASQUERADE_ACTION_BLOCKED'
    )
  })
})
