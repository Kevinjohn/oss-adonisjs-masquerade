import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { BaseSchema } from '@adonisjs/lucid/schema'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { createMasqueradeEventsTableV1 } from './lucid_events_table.ts'
import { createMasqueradeModesTableV1 } from './lucid_modes_table.ts'
import { fingerprintModeId } from '../transition_validation.ts'
import { eventsTableChecks, modesTableChecks, type TableCheck } from './lucid_table_checks.ts'
import { MASQUERADE_EVENTS_TABLE, MASQUERADE_MODES_TABLE } from './lucid_table_names.ts'

const MODES = MASQUERADE_MODES_TABLE
const EVENTS = MASQUERADE_EVENTS_TABLE
const FINGERPRINT = 'ended_mode_fingerprint'
// Before 0.12 a no-op control on an idle row recorded the mode ID that row had ended. The current
// ledger records none, and the events lifecycle check requires that.
const NOOP_MODE_ID = "CASE WHEN kind = 'control_noop' THEN NULL ELSE mode_id END"
const EVENT_COLUMNS = [
  'id',
  'mode_id',
  'authority_namespace',
  'actor_id',
  'actor_incarnation',
  'target_id',
  'target_incarnation',
  'at',
  'kind',
  'outcome_code',
  'access',
  'revision',
  'reason',
]
const MODE_COLUMNS = [
  'authority_namespace',
  'actor_id',
  'actor_incarnation',
  'revision',
  'revision_nonce',
  'state',
  'access',
  'mode_id',
  FINGERPRINT,
  'last_transition_id',
  'target_id',
  'target_incarnation',
  'actor_stamp_hash',
  'target_stamp_hash',
  'reason',
  'started_at',
  'expires_at',
  'updated_at',
]
// The indexes each rebuild creates again; SQLite names its own `sqlite_autoindex_*`.
const KNOWN_INDEXES = ['masquerade_modes_expiry_index', 'masquerade_events_retention_index']

interface TableState {
  columns: Map<string, { notNull: boolean }>
  checks: Set<string>
}

interface ModesUpgrade {
  needed: boolean
  hasFingerprint: boolean
  modeIdNotNull: boolean
  missingChecks: TableCheck[]
  /** Selects idle rows that still hold the mode ID they ended. */
  endedIdle: string
}

/**
 * A migration that upgrades `masquerade_modes` and `masquerade_events` tables created before 0.12
 * to the current v1 schema, keeping every row. Idle mode rows move their ended `mode_id` into
 * `ended_mode_fingerprint`, `control_noop` events drop the mode ID earlier versions recorded on
 * them, and both tables gain the lifecycle CHECK constraints. SQLite rebuilds the tables because it
 * cannot alter a column or add a CHECK in place, so it refuses while a view, trigger or foreign key
 * refers to them, or while they have a column or index the package does not define.
 *
 * It runs in the migration's transaction, or in its own when the migration disables transactions.
 * Tables that are already current are left unchanged, so it does nothing on a database created
 * by 0.12 or later. `down` changes nothing: the current store needs the upgraded schema.
 *
 * @throws `RuntimeException` naming the table when a table is missing, each CHECK constraint an
 * existing row would violate, or each SQLite view, trigger, referencing table, index and column a
 * rebuild would break or lose. Nothing is changed in any of these cases.
 * @throws `InvalidArgumentsException` for a dialect other than SQLite or PostgreSQL.
 *
 * @example
 * ```ts
 * import { UpgradeMasqueradeTablesV1 } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
 *
 * export default class extends UpgradeMasqueradeTablesV1 {}
 * ```
 */
export class UpgradeMasqueradeTablesV1 extends BaseSchema {
  /** Upgrade both tables; the migrator calls it. */
  async up() {
    this.defer((db) => upgradeTables(db))
  }
}

async function upgradeTables(client: QueryClientContract): Promise<void> {
  const dialect = client.dialect.name
  if (!['sqlite3', 'better-sqlite3', 'postgres'].includes(dialect))
    throw new InvalidArgumentsException(
      `Masquerade cannot upgrade its tables on the "${dialect}" dialect`
    )
  if (client.isTransaction) return upgradeInTransaction(client as TransactionClientContract)
  await client.transaction((trx) => upgradeInTransaction(trx))
}

async function upgradeInTransaction(trx: TransactionClientContract): Promise<void> {
  const postgres = trx.dialect.name === 'postgres'
  const readTable = postgres ? readPostgresTable : readSqliteTable
  const modes = await readTable(trx, MODES)
  const events = await readTable(trx, EVENTS)
  const hasFingerprint = modes.columns.has(FINGERPRINT)
  const modeIdNotNull = modes.columns.get('mode_id')?.notNull === true
  const missingModeChecks = modesTableChecks.filter((check) => !modes.checks.has(check.name))
  const modesUpgrade: ModesUpgrade = {
    needed: !hasFingerprint || modeIdNotNull || missingModeChecks.length > 0,
    hasFingerprint,
    modeIdNotNull,
    missingChecks: missingModeChecks,
    endedIdle: `state = 'idle' AND mode_id IS NOT NULL${hasFingerprint ? ` AND ${FINGERPRINT} IS NULL` : ''}`,
  }
  const missingEventChecks = eventsTableChecks.filter((check) => !events.checks.has(check.name))
  if (!postgres)
    await assertNoSqliteDependents(trx, [
      ...(modesUpgrade.needed ? [{ table: MODES, state: modes, known: MODE_COLUMNS }] : []),
      ...(missingEventChecks.length > 0
        ? [{ table: EVENTS, state: events, known: EVENT_COLUMNS }]
        : []),
    ])

  // Refuse before any change when a row would break a constraint the upgrade adds.
  const { endedIdle } = modesUpgrade
  const upgradedModes = `(SELECT state, access, target_id, target_incarnation, actor_stamp_hash,
      target_stamp_hash, reason, started_at, expires_at,
      CASE WHEN ${endedIdle} THEN NULL ELSE mode_id END AS mode_id,
      CASE WHEN ${endedIdle} THEN '${'0'.repeat(64)}' ELSE ${hasFingerprint ? FINGERPRINT : 'NULL'} END AS ${FINGERPRINT}
    FROM ${MODES}) AS upgraded`
  const upgradedEvents = `(SELECT kind, access, reason, target_id, target_incarnation,
      ${NOOP_MODE_ID} AS mode_id FROM ${EVENTS}) AS upgraded`
  const violated = [
    ...(await violatedChecks(trx, upgradedModes, modesUpgrade.missingChecks)),
    ...(await violatedChecks(trx, upgradedEvents, missingEventChecks)),
  ]
  if (violated.length > 0)
    throw new RuntimeException(
      `Masquerade cannot upgrade its tables: existing rows violate ${violated.join(', ')}`
    )

  await upgradeModesTable(trx, postgres, modesUpgrade)
  await upgradeEventsTable(trx, postgres, missingEventChecks)
}

async function upgradeModesTable(
  trx: TransactionClientContract,
  postgres: boolean,
  upgrade: ModesUpgrade
): Promise<void> {
  if (!upgrade.needed) return
  if (!postgres) return rebuildSqliteModesTable(trx)
  if (!upgrade.hasFingerprint)
    await trx.schema.alterTable(MODES, (table) => table.string(FINGERPRINT, 64).nullable())
  if (upgrade.modeIdNotNull)
    await trx.rawQuery(`ALTER TABLE ${MODES} ALTER COLUMN mode_id DROP NOT NULL`)
  await endModes(trx, upgrade.endedIdle)
  await addChecks(trx, MODES, upgrade.missingChecks)
}

async function rebuildSqliteModesTable(trx: TransactionClientContract): Promise<void> {
  const rows: Record<string, unknown>[] = await trx.knexQuery().from(MODES).select('*')
  await replaceSqliteTable(trx, MODES, 'masquerade_modes_expiry_index', async () => {
    await trx.schema.createTable(MODES, createMasqueradeModesTableV1)
    for (const row of rows) {
      const isEnded = row.state === 'idle' && row.mode_id !== null && !row[FINGERPRINT]
      await trx
        .knexQuery()
        .table(MODES)
        .insert({
          ...row,
          mode_id: isEnded ? null : row.mode_id,
          [FINGERPRINT]: isEnded
            ? fingerprintModeId(String(row.mode_id))
            : (row[FINGERPRINT] ?? null),
        })
    }
  })
}

async function upgradeEventsTable(
  trx: TransactionClientContract,
  postgres: boolean,
  missingChecks: TableCheck[]
): Promise<void> {
  if (missingChecks.length === 0) return
  if (postgres) {
    await trx.rawQuery(
      `UPDATE ${EVENTS} SET mode_id = NULL WHERE kind = 'control_noop' AND mode_id IS NOT NULL`
    )
    return addChecks(trx, EVENTS, missingChecks)
  }
  await replaceSqliteTable(trx, EVENTS, 'masquerade_events_retention_index', async (old) => {
    await trx.schema.createTable(EVENTS, createMasqueradeEventsTableV1)
    const columns = EVENT_COLUMNS.join(', ')
    const values = EVENT_COLUMNS.map((column) =>
      column === 'mode_id' ? NOOP_MODE_ID : column
    ).join(', ')
    await trx.rawQuery(`INSERT INTO ${EVENTS} (${columns}) SELECT ${values} FROM ${old}`)
  })
}

/** Read a table's columns and CHECK constraint names from the PostgreSQL catalog. */
async function readPostgresTable(
  trx: TransactionClientContract,
  table: string
): Promise<TableState> {
  const found = await trx.rawQuery('SELECT to_regclass(?) AS oid', [table])
  if (found.rows[0].oid === null) throw missingTable(table)
  const attributes = await trx.rawQuery(
    `SELECT attname, attnotnull FROM pg_attribute
     WHERE attrelid = to_regclass(?) AND attnum > 0 AND NOT attisdropped`,
    [table]
  )
  const constraints = await trx.rawQuery(
    "SELECT conname FROM pg_constraint WHERE conrelid = to_regclass(?) AND contype = 'c'",
    [table]
  )
  return {
    columns: new Map(
      attributes.rows.map((row: { attname: string; attnotnull: boolean }) => [
        row.attname,
        { notNull: row.attnotnull },
      ])
    ),
    checks: new Set(constraints.rows.map((row: { conname: string }) => row.conname)),
  }
}

/** Read a table's columns and CHECK constraint names from the SQLite schema. */
async function readSqliteTable(trx: TransactionClientContract, table: string): Promise<TableState> {
  const definition: { sql: string }[] = await trx.rawQuery(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table]
  )
  if (definition.length === 0) throw missingTable(table)
  const info: { name: string; notnull: number }[] = await trx.rawQuery(
    `PRAGMA table_info(${table})`
  )
  const checks = definition[0].sql.matchAll(/constraint\s+[`"[]?(\w+)[`"\]]?\s+check/gi)
  return {
    columns: new Map(info.map((row) => [row.name, { notNull: row.notnull === 1 }])),
    checks: new Set([...checks].map((match) => match[1])),
  }
}

async function violatedChecks(
  trx: TransactionClientContract,
  source: string,
  checks: TableCheck[]
): Promise<string[]> {
  const violated: string[] = []
  for (const check of checks) {
    const result = await trx
      .knexQuery()
      .from(trx.knexRawQuery(source))
      .whereRaw(`NOT (${check.expression})`)
      .count('* as count')
    if (Number(result[0].count) > 0) violated.push(check.name)
  }
  return violated
}

/** Move each ended idle row's mode ID into its fingerprint. */
async function endModes(trx: TransactionClientContract, endedIdle: string) {
  const ended: Record<string, unknown>[] = await trx
    .knexQuery()
    .from(MODES)
    .whereRaw(endedIdle)
    .select('authority_namespace', 'actor_id', 'actor_incarnation', 'mode_id')
  for (const row of ended)
    await trx
      .knexQuery()
      .table(MODES)
      .where({
        authority_namespace: row.authority_namespace,
        actor_id: row.actor_id,
        actor_incarnation: row.actor_incarnation,
      })
      .update({ mode_id: null, [FINGERPRINT]: fingerprintModeId(String(row.mode_id)) })
}

async function addChecks(trx: TransactionClientContract, table: string, checks: TableCheck[]) {
  for (const check of checks)
    await trx.schema.alterTable(table, (builder) => builder.check(check.expression, [], check.name))
}

/**
 * Refuse a SQLite rebuild that would break or lose something the application added to one of the
 * tables: renaming a table rewrites the views and foreign keys that refer to it, dropping it drops
 * its triggers and indexes, and the new table has only the columns the package defines.
 */
async function assertNoSqliteDependents(
  trx: TransactionClientContract,
  rebuilt: { table: string; state: TableState; known: string[] }[]
) {
  if (rebuilt.length === 0) return
  const tables = rebuilt.map(({ table }) => table)
  const objects: { type: string; name: string; sql: string | null }[] = await trx.rawQuery(
    "SELECT type, name, sql FROM sqlite_master WHERE type IN ('view', 'trigger')"
  )
  const dependents = objects
    .filter(({ sql }) => tables.some((table) => new RegExp(`\\b${table}\\b`, 'i').test(sql ?? '')))
    .map(({ type, name }) => `${type} ${name}`)
  const references: { name: string; target: string }[] = await trx.rawQuery(
    `SELECT DISTINCT m.name AS name, f."table" AS target
     FROM sqlite_master AS m, pragma_foreign_key_list(m.name) AS f
     WHERE m.type = 'table' AND m.name NOT IN (?, ?)`,
    [MODES, EVENTS]
  )
  const referencing = references.filter(({ target }) => tables.includes(target.toLowerCase()))
  dependents.push(...new Set(referencing.map(({ name }) => `table ${name}`)))
  const indexes: { name: string }[] = await trx.rawQuery(
    `SELECT name FROM sqlite_master
     WHERE type = 'index' AND tbl_name IN (${tables.map(() => '?').join(', ')})
       AND name NOT LIKE 'sqlite_autoindex_%' AND name NOT IN (?, ?)`,
    [...tables, ...KNOWN_INDEXES]
  )
  dependents.push(...indexes.map(({ name }) => `index ${name}`))
  for (const { table, state, known } of rebuilt)
    for (const column of state.columns.keys())
      if (!known.includes(column)) dependents.push(`column ${table}.${column}`)
  if (dependents.length > 0)
    throw new RuntimeException(
      `Masquerade cannot upgrade its tables: SQLite rebuilds ${tables.join(' and ')}, which would break ${dependents.join(', ')}. Drop them before the upgrade and create them again afterwards`
    )
}

/** Rename the old table aside, let `create` build and fill the new one, then drop the old one. */
async function replaceSqliteTable(
  trx: TransactionClientContract,
  table: string,
  index: string,
  create: (old: string) => Promise<void>
) {
  const old = `${table}_before_upgrade`
  await trx.rawQuery(`ALTER TABLE ${table} RENAME TO ${old}`)
  // Index names are schema-wide in SQLite, so the old index must go before the new table has it.
  await trx.rawQuery(`DROP INDEX IF EXISTS ${index}`)
  await create(old)
  await trx.rawQuery(`DROP TABLE ${old}`)
}

function missingTable(table: string): RuntimeException {
  return new RuntimeException(`Masquerade cannot upgrade its tables: table "${table}" is missing`)
}
