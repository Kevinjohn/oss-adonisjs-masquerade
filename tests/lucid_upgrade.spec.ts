import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { createHash, randomUUID } from 'node:crypto'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { UpgradeMasqueradeTablesV1 } from '../src/stores/lucid.ts'
import type { ActiveModeRow } from '../src/types.ts'
import { endingTransition, sqlFixture, transition } from './helpers/sql_store.ts'

type Fixture = Awaited<ReturnType<typeof sqlFixture>>

// The table helpers exactly as v0.8.0 to v0.11.0 shipped them, from `git show v0.11.0:src/stores/`.
type TableBuilder = Parameters<Parameters<QueryClientContract['schema']['createTable']>[1]>[0]

function createModesTableV0_11(table: TableBuilder): void {
  table.string('authority_namespace', 128).notNullable()
  table.string('actor_id', 255).notNullable()
  table.string('actor_incarnation', 128).notNullable()
  // A primary key, not only a unique index, gives PostgreSQL logical replication a replica
  // identity, so UPDATEs succeed in databases with a FOR ALL TABLES publication.
  table.primary(
    ['authority_namespace', 'actor_id', 'actor_incarnation'],
    'masquerade_modes_owner_unique'
  )
  table.bigInteger('revision').notNullable()
  table.string('revision_nonce', 32).notNullable()
  table.string('state', 6).notNullable()
  table.string('access', 8).nullable()
  table.string('mode_id', 36).notNullable()
  table.string('last_transition_id', 36).notNullable()
  table.string('target_id', 255).nullable()
  table.string('target_incarnation', 128).nullable()
  table.string('actor_stamp_hash', 64).nullable()
  table.string('target_stamp_hash', 64).nullable()
  table.text('reason').nullable()
  table.string('started_at', 24).nullable()
  table.string('expires_at', 24).nullable()
  table.string('updated_at', 24).notNullable()
  table.index(['state', 'expires_at', 'updated_at'], 'masquerade_modes_expiry_index')
}

function createEventsTableV0_11(table: TableBuilder): void {
  table.string('id', 36).primary()
  table.string('mode_id', 36).nullable()
  table.string('authority_namespace', 128).notNullable()
  table.string('actor_id', 255).notNullable()
  table.string('actor_incarnation', 128).notNullable()
  table.string('target_id', 255).nullable()
  table.string('target_incarnation', 128).nullable()
  table.string('at', 24).notNullable()
  table.string('kind', 32).notNullable()
  table.string('outcome_code', 128).notNullable()
  table.string('access', 8).nullable()
  table.bigInteger('revision').notNullable()
  table.text('reason').nullable()
  table.index(['at', 'id'], 'masquerade_events_retention_index')
}

const owner = { authority_namespace: 'sql', actor_incarnation: 'original' }
const endedModeId = randomUUID()
const activeModeId = randomUUID()

/** Rows as the v0.11 store wrote them: an idle row keeps the mode ID it ended. */
const seededModes = [
  {
    ...owner,
    actor_id: 'idle-operator',
    revision: 2,
    revision_nonce: 'c'.repeat(32),
    state: 'idle',
    access: null,
    mode_id: endedModeId,
    last_transition_id: randomUUID(),
    target_id: null,
    target_incarnation: null,
    actor_stamp_hash: null,
    target_stamp_hash: null,
    reason: null,
    started_at: null,
    expires_at: null,
    updated_at: '2025-12-31T00:10:00.000Z',
  },
  {
    ...owner,
    actor_id: 'active-operator',
    revision: 1,
    revision_nonce: 'd'.repeat(32),
    state: 'active',
    access: 'edit',
    mode_id: activeModeId,
    last_transition_id: randomUUID(),
    target_id: 'diana-prince',
    target_incarnation: 'original',
    actor_stamp_hash: 'a'.repeat(64),
    target_stamp_hash: 'b'.repeat(64),
    reason: 'Support request',
    started_at: '2025-12-31T23:50:00.000Z',
    expires_at: '2026-01-01T00:20:00.000Z',
    updated_at: '2025-12-31T23:50:00.000Z',
  },
]
const seededEvents = [
  event('idle-operator', 'started', endedModeId, 1, '2025-12-31T00:00:00.000Z', 'Support request'),
  event('idle-operator', 'stopped', endedModeId, 2, '2025-12-31T00:10:00.000Z'),
  event(
    'active-operator',
    'started',
    activeModeId,
    1,
    '2025-12-31T23:50:00.000Z',
    'Support request'
  ),
  {
    // v0.11 recorded the ended mode ID on a no-op stop of an idle row.
    ...event('idle-operator', 'control_noop', endedModeId, 2, '2025-12-31T00:11:00.000Z'),
    target_id: null,
    target_incarnation: null,
    access: null,
    outcome_code: 'idle',
  },
]

function event(
  actorId: string,
  kind: string,
  modeId: string | null,
  revision: number,
  at: string,
  reason: string | null = null
) {
  return {
    ...owner,
    id: randomUUID(),
    actor_id: actorId,
    mode_id: modeId,
    target_id: 'diana-prince',
    target_incarnation: 'original',
    at,
    kind,
    outcome_code: kind,
    access: 'edit',
    revision,
    reason,
  }
}

async function createV011Tables(f: Fixture) {
  await f.client.schema.createTable('masquerade_modes', createModesTableV0_11)
  await f.client.schema.createTable('masquerade_events', createEventsTableV0_11)
  await f.client.table('masquerade_modes').multiInsert(seededModes)
  await f.client.table('masquerade_events').multiInsert(seededEvents)
}

/** Run the helper the way a host migration does. */
async function migrate(client: QueryClientContract) {
  class UpgradeMasqueradeTables extends UpgradeMasqueradeTablesV1 {}
  await new UpgradeMasqueradeTables(client, 'upgrade_masquerade_tables', false).execUp()
}

async function schemaSnapshot(f: Fixture): Promise<unknown> {
  if (f.pg) {
    const columns = await f.client.rawQuery(
      `select table_name, column_name, is_nullable, data_type, character_maximum_length
       from information_schema.columns where table_schema = current_schema()
       order by table_name, column_name`
    )
    const constraints = await f.client.rawQuery(
      `select conname, pg_get_constraintdef(oid) as definition from pg_constraint
       where connamespace = current_schema()::regnamespace order by conname`
    )
    const indexes = await f.client.rawQuery(
      `select indexname, replace(indexdef, current_schema() || '.', '') as indexdef
       from pg_indexes where schemaname = current_schema() order by indexname`
    )
    return [columns.rows, constraints.rows, indexes.rows]
  }
  return f.client.rawQuery(
    "select type, name, tbl_name, sql from sqlite_master where name not like 'sqlite_%' order by name"
  )
}

function sortById<T extends { id: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => left.id.localeCompare(right.id))
}

function normalize<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map((row) => ({ ...row, revision: Number(row.revision) }))
}

test('the upgrade keeps v0.11 rows and lets the store read, start, stop and expire them', async ({
  assert,
}) => {
  const f = await sqlFixture({ createTables: false })
  try {
    await createV011Tables(f)
    await migrate(f.client)

    const modes = await f.client.from('masquerade_modes').orderBy('actor_id')
    assert.lengthOf(modes, 2)
    const [active, idle] = modes
    assert.deepEqual(normalize([idle])[0], {
      ...seededModes[0],
      mode_id: null,
      ended_mode_fingerprint: createHash('sha256').update(endedModeId).digest('hex'),
    })
    assert.deepEqual(normalize([active])[0], { ...seededModes[1], ended_mode_fingerprint: null })
    assert.deepEqual(
      sortById(normalize(await f.client.from('masquerade_events'))),
      sortById(
        seededEvents.map((row) => (row.kind === 'control_noop' ? { ...row, mode_id: null } : row))
      )
    )

    const idleOwner = { namespace: 'sql', actorId: 'idle-operator', actorIncarnation: 'original' }
    const activeOwner = { ...idleOwner, actorId: 'active-operator' }
    const idleRow = await f.store.read(idleOwner)
    assert.equal(idleRow?.state, 'idle')
    const activeRow = (await f.store.read(activeOwner)) as ActiveModeRow
    assert.equal(activeRow.modeId, activeModeId)

    // The fingerprint still refuses the ended mode ID, so the upgrade kept its meaning.
    const reused = transition(3, 'idle-operator')
    reused.next.modeId = endedModeId
    reused.event.modeId = endedModeId
    await assert.rejects(
      () => f.store.compareAndSet(reused),
      errors.E_MASQUERADE_INVALID_TRANSITION
    )

    const started = transition(3, 'idle-operator')
    const stop = endingTransition(activeRow, 'stopped', '2026-01-01T00:05:00.000Z')
    const expire = endingTransition(started.next, 'expired', '2026-01-01T00:15:00.000Z')
    for (const input of [started, stop, expire]) {
      const outcome = await f.store.compareAndSet(input)
      assert.equal(outcome.status, 'applied')
    }
    assert.lengthOf(await f.client.from('masquerade_events'), seededEvents.length + 3)

    // The new constraints hold on the upgraded tables.
    await assert.rejects(
      () =>
        f.client
          .from('masquerade_modes')
          .where('actor_id', 'idle-operator')
          .update({ mode_id: endedModeId }),
      /check constraint/i
    )
    await assert.rejects(
      () => f.client.from('masquerade_events').update({ kind: 'other' }),
      /check constraint/i
    )
  } finally {
    await f.cleanup()
  }
})

test('the store cannot start from a v0.11 idle row before the upgrade', async ({ assert }) => {
  const f = await sqlFixture({ createTables: false })
  try {
    await createV011Tables(f)
    await assert.rejects(
      () => f.store.compareAndSet(transition(3, 'idle-operator')),
      errors.E_MASQUERADE_INVALID_MODE_ROW
    )
  } finally {
    await f.cleanup()
  }
})

test('the upgraded schema matches a fresh one and a second run changes nothing', async ({
  assert,
}) => {
  const fresh = await sqlFixture()
  let freshSchema: unknown
  try {
    freshSchema = await schemaSnapshot(fresh)
    await migrate(fresh.client)
    assert.deepEqual(await schemaSnapshot(fresh), freshSchema)
  } finally {
    await fresh.cleanup()
  }

  const f = await sqlFixture({ createTables: false })
  try {
    await createV011Tables(f)
    await f.client.transaction((trx) => migrate(trx))
    const upgraded = await schemaSnapshot(f)
    assert.deepEqual(upgraded, freshSchema)
    const rows = await f.client.from('masquerade_modes').orderBy('actor_id')
    await migrate(f.client)
    assert.deepEqual(await schemaSnapshot(f), upgraded)
    assert.deepEqual(await f.client.from('masquerade_modes').orderBy('actor_id'), rows)
  } finally {
    await f.cleanup()
  }
})

test('the upgrade names a violated constraint and changes nothing', async ({ assert }) => {
  const f = await sqlFixture({ createTables: false })
  try {
    await createV011Tables(f)
    await f.client
      .from('masquerade_modes')
      .where('actor_id', 'idle-operator')
      .update({ target_id: 'diana-prince' })
    await f.client
      .table('masquerade_events')
      .insert({ ...seededEvents[1], id: randomUUID(), kind: 'other' })
    const before = await schemaSnapshot(f)
    const modes = await f.client.from('masquerade_modes').orderBy('actor_id')

    const error = await migrate(f.client).catch((caught: unknown) => caught)
    assert.instanceOf(error, RuntimeException)
    assert.equal(
      (error as Error).message,
      'Masquerade cannot upgrade its tables: existing rows violate masquerade_modes_lifecycle_check, masquerade_events_kind_check'
    )
    assert.deepEqual(await schemaSnapshot(f), before)
    assert.deepEqual(await f.client.from('masquerade_modes').orderBy('actor_id'), modes)
  } finally {
    await f.cleanup()
  }
})

test('a view over the tables survives a PostgreSQL upgrade and stops a SQLite rebuild', async ({
  assert,
}) => {
  const f = await sqlFixture({ createTables: false })
  try {
    await createV011Tables(f)
    await f.client.rawQuery('CREATE VIEW masquerade_report AS SELECT id FROM masquerade_events')
    if (f.pg) {
      await migrate(f.client)
      const report = await f.client.rawQuery('SELECT id FROM masquerade_report')
      assert.lengthOf(report.rows, seededEvents.length)
      return
    }
    const before = await schemaSnapshot(f)
    await assert.rejects(
      () => migrate(f.client),
      'Masquerade cannot upgrade its tables: SQLite rebuilds masquerade_modes and masquerade_events, which would break view masquerade_report. Drop them before the upgrade and create them again afterwards'
    )
    assert.deepEqual(await schemaSnapshot(f), before)
  } finally {
    if (f.pg) await f.client.rawQuery('DROP VIEW IF EXISTS masquerade_report')
    await f.cleanup()
  }
})

test('a SQLite rebuild refuses what it would lose and changes nothing', async ({ assert }) => {
  const cases: [string, string, string[]][] = [
    [
      'a host column',
      'ALTER TABLE masquerade_events ADD COLUMN ticket TEXT',
      ['column masquerade_events.ticket'],
    ],
    [
      'a foreign key from a host table',
      'CREATE TABLE masquerade_notes (id INTEGER PRIMARY KEY, event_id VARCHAR(36) REFERENCES masquerade_events (id) ON DELETE CASCADE, actor_namespace TEXT, actor_id TEXT, actor_incarnation TEXT, FOREIGN KEY (actor_namespace, actor_id, actor_incarnation) REFERENCES masquerade_modes (authority_namespace, actor_id, actor_incarnation))',
      ['table masquerade_notes'],
    ],
    [
      'a host index',
      'CREATE INDEX masquerade_events_kind_index ON masquerade_events (kind)',
      ['index masquerade_events_kind_index'],
    ],
  ]
  for (const [label, statement, broken] of cases) {
    const f = await sqlFixture({ createTables: false })
    try {
      if (f.pg) return
      await createV011Tables(f)
      await f.client.rawQuery(statement)
      const before = await schemaSnapshot(f)
      const events = await f.client.from('masquerade_events').orderBy('id')
      const error = await migrate(f.client).catch((caught: unknown) => caught)
      assert.instanceOf(error, RuntimeException, label)
      assert.equal(
        (error as Error).message,
        `Masquerade cannot upgrade its tables: SQLite rebuilds masquerade_modes and masquerade_events, which would break ${broken.join(', ')}. Drop them before the upgrade and create them again afterwards`,
        label
      )
      assert.deepEqual(await schemaSnapshot(f), before, label)
      assert.deepEqual(await f.client.from('masquerade_events').orderBy('id'), events, label)
    } finally {
      await f.cleanup()
    }
  }
})

test('a PostgreSQL upgrade rewrites only the control_noop events it changes', async ({
  assert,
}) => {
  const f = await sqlFixture({ createTables: false })
  try {
    if (!f.pg) return
    await createV011Tables(f)
    const versions = async (): Promise<{ id: string; kind: string; version: string }[]> => {
      const result = await f.client.rawQuery(
        'SELECT id, kind, xmin::text AS version FROM masquerade_events'
      )
      return result.rows
    }
    const before = await versions()
    await migrate(f.client)
    const upgraded = await versions()
    const after = new Map(upgraded.map((row) => [row.id, row.version]))
    for (const row of before)
      if (row.kind === 'control_noop') assert.notEqual(after.get(row.id), row.version)
      else assert.equal(after.get(row.id), row.version, row.kind)
  } finally {
    await f.cleanup()
  }
})

test('the upgrade names a missing table', async ({ assert }) => {
  const f = await sqlFixture({ createTables: false })
  try {
    await f.client.schema.createTable('masquerade_modes', createModesTableV0_11)
    await assert.rejects(
      () => migrate(f.client),
      'Masquerade cannot upgrade its tables: table "masquerade_events" is missing'
    )
  } finally {
    await f.cleanup()
  }
})
