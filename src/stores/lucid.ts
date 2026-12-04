import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { debug } from '../debug.ts'
import type { LucidControlClient, LucidControlStoreOptions } from './types.ts'
export type { LucidControlClient, LucidControlStoreOptions } from './types.ts'
import { MASQUERADE_EVENTS_TABLE, MASQUERADE_MODES_TABLE } from './lucid_table_names.ts'
export { MASQUERADE_EVENTS_TABLE, MASQUERADE_MODES_TABLE } from './lucid_table_names.ts'
import {
  E_MASQUERADE_INVALID_CONFIGURATION,
  E_MASQUERADE_INVALID_MODE_ROW,
  E_MASQUERADE_STORE_UNAVAILABLE,
} from '../errors.ts'
import { setTimeout } from 'node:timers/promises'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { requireValidModeRow } from '../row_validation.ts'
import { assertBatchLimit, assertDatedBatch, MAX_PRUNE_BATCH_SIZE } from '../store_batch_input.ts'
import { validateTransition } from '../transition_validation.ts'
import { assertControlOutcome } from '../control_outcome_validation.ts'
import type {
  ActiveBatchOptions,
  CasOutcome,
  CompareAndSetInput,
  ControlOutcomeEvent,
  ControlStore,
  Instant,
  ModeRow,
  OwnerKey,
  SkippedModeOwner,
} from '../types.ts'
import {
  decodeRow,
  buildAuditRecord,
  ownerColumns,
  buildOwnerRecord,
  buildModeRecord,
} from './lucid_row.ts'
export { createMasqueradeModesTableV1 } from './lucid_modes_table.ts'
export { createMasqueradeEventsTableV1 } from './lucid_events_table.ts'
export { UpgradeMasqueradeTablesV1 } from './lucid_upgrade.ts'

type WriteKnex = ReturnType<LucidControlClient['getWriteClient']>
type Transaction = TransactionClientContract['knexClient']
type Completion = { ok: true } | { ok: false; error: unknown }
type CasAttemptState =
  | { kind: 'checked_out' }
  | {
      kind: 'open' | 'committing' | 'rolling_back'
      transaction: Transaction
      completion: Promise<Completion>
    }
type CasAttemptOutcome =
  { kind: 'settled'; outcome: CasOutcome } | { kind: 'retry'; cause: unknown }

function isBusyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT', 'SQLITE_LOCKED'].includes(String(error.code))
  )
}
function isDefiniteCommitFailure(error: unknown): boolean {
  if (isBusyError(error)) return true
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  return (
    /^23\d{3}$/.test(code) ||
    ['40001', '40P01', 'SQLITE_CONSTRAINT'].some((value) => code.startsWith(value))
  )
}
/** PostgreSQL serialization failure or deadlock: a concurrent change won, so the CAS lost. */
function isSerializationFailure(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  return code === '40001' || code === '40P01'
}
/**
 * Inject db.connection() in write mode; transaction clients and read replicas are unsupported.
 *
 * After a failed cleanup or connection release the adapter retires itself and answers every
 * operation as unavailable. Build it inside the configured `store` factory: the service reopens the
 * store through that factory after a failure, so a fresh adapter picks up the host's reconnected
 * pool.
 *
 * @throws `E_MASQUERADE_INVALID_CONFIGURATION` (field `store`) for an unsupported client or
 * out-of-range retry options.
 *
 * @example
 * ```ts
 * import { LucidControlStore } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
 * import db from '@adonisjs/lucid/services/db'
 *
 * export const supportStore = new LucidControlStore(db.connection(), {
 *   sqliteBusyRetries: 5,
 * })
 * ```
 */
export class LucidControlStore implements ControlStore {
  readonly #client: LucidControlClient
  readonly #retries: number
  readonly #delay: number
  #availability: 'available' | 'retired' | 'pool_retired' = 'available'
  #assertAvailable(): void {
    if (this.#availability !== 'available') throw new E_MASQUERADE_STORE_UNAVAILABLE()
  }
  #retireStore(): void {
    if (this.#availability !== 'available') return
    this.#availability = 'retired'
    debug('Masquerade retired its control store after a connection release failure')
  }
  #retireWritePool(knex: WriteKnex): void {
    if (this.#availability === 'pool_retired') return
    this.#availability = 'pool_retired'
    debug(
      'Masquerade retired its control store and quarantined the SQLite pool after a rollback failure'
    )
    // A dirty SQLite transaction can still hold its write lock. Block new checkouts and
    // let existing owners drain without awaiting shutdown while we hold a checkout.
    void knex.destroy().catch(() => debug('Masquerade could not shut down the dirty SQLite pool'))
  }
  constructor(client: LucidControlClient, options: LucidControlStoreOptions = {}) {
    this.#client = client
    this.#retries = options.sqliteBusyRetries ?? 3
    this.#delay = options.sqliteBusyDelayMs ?? 10
    if (
      client.isTransaction ||
      client.mode === 'read' ||
      !['sqlite3', 'better-sqlite3', 'postgres'].includes(client.dialect.name) ||
      !Number.isInteger(this.#retries) ||
      this.#retries < 0 ||
      this.#retries > 10 ||
      !Number.isInteger(this.#delay) ||
      this.#delay < 0 ||
      this.#delay > 1000 ||
      client.getWriteClient().client.config.connectionPool !== undefined
    )
      throw new E_MASQUERADE_INVALID_CONFIGURATION('store')
  }
  /**
   * Read the latest mode row for one owner.
   *
   * @example
   * ```ts
   * const row = await store.read({
   *   namespace: 'users',
   *   actorId: 'support-operator',
   *   actorIncarnation: '1',
   * })
   * ```
   */
  async read(owner: OwnerKey): Promise<ModeRow | null> {
    this.#assertAvailable()
    const raw = await this.#client
      .knexQuery()
      .from(MASQUERADE_MODES_TABLE)
      .where(buildOwnerRecord(owner))
      .first()
    return raw ? decodeRow(raw, owner) : null
  }
  /**
   * Reload the owner row under a lock held by the host's write transaction.
   *
   * @example
   * ```ts
   * await db.transaction(async (trx) => {
   *   const row = await store.readForUpdate(owner, trx)
   *   return row?.revision
   * })
   * ```
   */
  async readForUpdate(owner: OwnerKey, transaction: unknown): Promise<ModeRow | null> {
    this.#assertAvailable()
    const trx = transaction as Partial<TransactionClientContract> | null
    const write = this.#client.getWriteClient()
    if (
      trx?.isTransaction !== true ||
      trx.isCompleted !== false ||
      trx.knexClient?.isTransaction !== true ||
      // The transaction's Knex client inherits its parent write client's config object.
      trx.knexClient.client?.config !== write.client.config
    )
      throw new InvalidArgumentsException(
        'Masquerade requires a live transaction from the configured Lucid write client'
      )

    const modes = trx.knexClient.table(MASQUERADE_MODES_TABLE)
    const query = modes.clone().where(buildOwnerRecord(owner))
    if (this.#client.dialect.name === 'postgres') {
      query.forUpdate()
    } else {
      // SQLite has no row locks. A zero-row UPDATE reserves the writer without changing a row
      // or firing row triggers, and rejects a transaction whose read snapshot cannot be upgraded.
      await modes.whereRaw('1 = 0').update('revision', trx.knexClient.ref('revision'))
    }
    const raw = await query.first()
    return raw ? decodeRow(raw, owner) : null
  }
  /**
   * Replace an expected mode row and append its transition event together.
   *
   * @example
   * ```ts
   * const outcome = await store.compareAndSet({
   *   owner,
   *   expected: current?.revision ?? null,
   *   next,
   *   event,
   * })
   * ```
   */
  async compareAndSet(input: CompareAndSetInput): Promise<CasOutcome> {
    this.#assertAvailable()
    requireValidModeRow(input.next, input.owner)
    const transitionInput = structuredClone(input)
    for (let attempt = 0; ; attempt++) {
      this.#assertAvailable()
      const result = await this.#runCasAttempt(transitionInput)
      if (result.kind === 'settled') return result.outcome
      if (attempt === this.#retries) throw result.cause
      this.#assertAvailable()
      await setTimeout(this.#delay)
    }
  }

  async #runCasAttempt(input: CompareAndSetInput): Promise<CasAttemptOutcome> {
    const knex = this.#client.getWriteClient()
    const connection = await knex.client.acquireConnection()
    let state: CasAttemptState = { kind: 'checked_out' }
    try {
      const transaction = await knex.transaction({ connection })
      const completion = transaction.executionPromise.then(
        (): Completion => ({ ok: true }),
        (error: unknown): Completion => ({ ok: false, error })
      )
      state = { kind: 'open', transaction, completion }
      const changed = await this.#writeMode(transaction, input)
      if (!changed) {
        state = { ...state, kind: 'rolling_back' }
        await transaction.rollback()
        const outcome = await completion
        if (!outcome.ok) throw outcome.error
        return { kind: 'settled', outcome: { status: 'conflict' } }
      }
      await transaction.table(MASQUERADE_EVENTS_TABLE).insert(buildAuditRecord(input.event))
      state = { ...state, kind: 'committing' }
      await transaction.commit()
      const outcome = await completion
      if (!outcome.ok) throw outcome.error
      return { kind: 'settled', outcome: { status: 'applied', transitionId: input.event.id } }
    } catch (error) {
      return await this.#recoverCasAttempt(knex, connection, state, input.event.id, error)
    } finally {
      try {
        await knex.client.releaseConnection(connection)
      } catch {
        // Releasing the checkout cannot change an acknowledged result. Leave the host's
        // pool intact and stop further operations through this adapter.
        this.#retireStore()
      }
    }
  }

  async #writeMode(transaction: Transaction, input: CompareAndSetInput): Promise<boolean> {
    const owner = buildOwnerRecord(input.owner)
    const raw = await transaction.from(MASQUERADE_MODES_TABLE).where(owner).forUpdate().first()
    const current = raw ? decodeRow(raw, input.owner) : null
    if ((current?.revision ?? null) !== input.expected) return false
    const endedModeFingerprint = validateTransition(input, current, raw?.ended_mode_fingerprint)
    const record = buildModeRecord(input.next, endedModeFingerprint)
    const query = transaction.table(MASQUERADE_MODES_TABLE)
    const changed =
      input.expected === null
        ? await query.insert(record).onConflict(ownerColumns).ignore().returning('revision')
        : await query
            .where(owner)
            .where('revision', input.expected)
            .update(record)
            .returning('revision')
    return changed.length > 0
  }

  async #recoverCasAttempt(
    knex: WriteKnex,
    connection: Awaited<ReturnType<WriteKnex['client']['acquireConnection']>>,
    state: CasAttemptState,
    transitionId: string,
    error: unknown
  ): Promise<CasAttemptOutcome> {
    const postgres = this.#client.dialect.name === 'postgres'
    const indeterminate = state.kind === 'committing' && !isDefiniteCommitFailure(error)
    let definiteFailure = error
    try {
      if (state.kind !== 'checked_out') {
        const { transaction, completion } = state
        if (!transaction.isCompleted()) {
          state = { ...state, kind: 'rolling_back' }
          await transaction.rollback()
        }
        const outcome = await completion
        if (!outcome.ok && state.kind === 'rolling_back') throw outcome.error
        if (!postgres) {
          // A failed SQLite COMMIT can leave a transaction open after Knex marks it complete.
          try {
            await knex.raw('ROLLBACK').connection(connection)
          } catch (cleanupError) {
            if (
              !(cleanupError instanceof Error) ||
              !cleanupError.message.includes('no transaction is active')
            )
              throw cleanupError
          }
        }
      }
    } catch (cleanupError) {
      if (postgres) {
        // Losing a PostgreSQL session discards its transaction. Quarantine only its connection.
        ;(connection as { __knex__disposed?: unknown }).__knex__disposed ??= cleanupError
      } else {
        this.#retireWritePool(knex)
        definiteFailure = cleanupError
      }
      if (!indeterminate) throw definiteFailure
    }
    if (indeterminate)
      return { kind: 'settled', outcome: { status: 'indeterminate', transitionId } }
    if (postgres && isSerializationFailure(error))
      return { kind: 'settled', outcome: { status: 'conflict' } }
    if (!postgres && isBusyError(error)) return { kind: 'retry', cause: error }
    throw error
  }
  /**
   * Append a control outcome without changing the mode row.
   *
   * @example
   * ```ts
   * await store.recordControlOutcome(deniedStart)
   * ```
   */
  async recordControlOutcome(event: ControlOutcomeEvent): Promise<void> {
    this.#assertAvailable()
    assertControlOutcome(event)
    await this.#client.knexQuery().table(MASQUERADE_EVENTS_TABLE).insert(buildAuditRecord(event))
  }
  /**
   * Fetch one bounded batch of expired mode rows.
   *
   * @example
   * ```ts
   * const expired = await store.expiredBatch({ now: new Date().toISOString(), limit: 100 })
   * ```
   */
  async expiredBatch(input: { now: Instant; limit: number }): Promise<ModeRow[]> {
    this.#assertAvailable()
    assertDatedBatch(input.limit, input.now)
    const columns = ['updated_at', ...ownerColumns]
    const source = this.#client
      .knexQuery()
      .from(MASQUERADE_MODES_TABLE)
      .where('state', 'active')
      .where('expires_at', '<=', input.now)
      .where('updated_at', '<=', input.now)
      .where('revision', '<', Number.MAX_SAFE_INTEGER)
      .orderBy(columns)
    const expired: ModeRow[] = []
    let budget = MAX_PRUNE_BATCH_SIZE
    let after: string[] | undefined
    while (budget > 0) {
      // Start with the requested size. Only a full page with malformed rows needs lookahead.
      const pageSize = after ? budget : Math.min(input.limit, budget)
      const query = source.clone().limit(pageSize)
      if (after) query.whereRaw('(??, ??, ??, ??) > (?, ?, ?, ?)', [...columns, ...after])
      const rows: Record<string, string>[] = await query
      for (const raw of rows) {
        try {
          expired.push(decodeRow(raw))
          if (expired.length === input.limit) return expired
        } catch (error) {
          if (!(error instanceof E_MASQUERADE_INVALID_MODE_ROW)) throw error
          debug('Masquerade skipped a malformed expired mode row')
        }
      }
      if (rows.length < pageSize) break
      budget -= rows.length
      const last = rows.at(-1)!
      after = columns.map((column) => last[column])
    }
    return expired
  }
  /**
   * Fetch active mode snapshots, including lapsed rows when activeAt is omitted.
   *
   * @example
   * ```ts
   * const active = await store.activeBatch({ limit: 100 })
   * ```
   */
  async activeBatch({ limit, activeAt, onSkipped }: ActiveBatchOptions): Promise<ModeRow[]> {
    this.#assertAvailable()
    if (activeAt === undefined) assertBatchLimit(limit)
    else assertDatedBatch(limit, activeAt)

    const columns = ['updated_at', ...ownerColumns]
    const source = this.#client
      .knexQuery()
      .from(MASQUERADE_MODES_TABLE)
      .where('state', 'active')
      .orderBy(columns)
    if (activeAt !== undefined) source.where('expires_at', '>', activeAt)

    const pageSize = Math.min(Math.max(limit, 100), 1000)
    const active: ModeRow[] = []
    let through: (string | Buffer)[] | undefined
    const candidates = source.clone().where('revision', '<', Number.MAX_SAFE_INTEGER)
    for await (const raw of this.#activeBatchRows(candidates, columns, pageSize)) {
      let row: ModeRow
      try {
        row = decodeRow(raw)
      } catch (error) {
        if (!(error instanceof E_MASQUERADE_INVALID_MODE_ROW)) throw error
        onSkipped?.(this.#rawOwner(raw))
        continue
      }
      active.push(row)
      if (active.length === limit) {
        through = columns.map((column) => raw[column])
        break
      }
    }

    if (onSkipped) {
      // Saturated revisions do not consume candidate slots. Report them within the scanned range.
      const exhausted = source
        .clone()
        .select(columns)
        .where('revision', '>=', Number.MAX_SAFE_INTEGER)
      if (through) exhausted.whereRaw('(??, ??, ??, ??) <= (?, ?, ?, ?)', [...columns, ...through])
      for await (const raw of this.#activeBatchRows(exhausted, columns, pageSize)) {
        onSkipped(this.#rawOwner(raw))
      }
    }
    return active
  }

  async *#activeBatchRows(
    source: ReturnType<LucidControlClient['knexQuery']>,
    columns: string[],
    pageSize: number
  ): AsyncGenerator<Record<string, string | Buffer>> {
    let after: (string | Buffer)[] | undefined
    while (true) {
      const query = source.clone().limit(pageSize)
      if (after) query.whereRaw('(??, ??, ??, ??) > (?, ?, ?, ?)', [...columns, ...after])
      const rows: Record<string, string | Buffer>[] = await query
      yield* rows
      if (rows.length < pageSize) return
      const last = rows.at(-1)!
      after = columns.map((column) => last[column])
    }
  }

  #rawOwner(raw: Record<string, string | Buffer>): SkippedModeOwner {
    const component = (value: string | Buffer) =>
      Buffer.isBuffer(value) ? { blobHex: value.toString('hex') } : value
    return {
      namespace: component(raw.authority_namespace),
      actorId: component(raw.actor_id),
      actorIncarnation: component(raw.actor_incarnation),
    }
  }
  /**
   * Delete a bounded batch of old audit events.
   *
   * @example
   * ```ts
   * const deleted = await store.pruneEvents({ before: '2026-01-01T00:00:00.000Z', limit: 100 })
   * ```
   */
  async pruneEvents(input: { before: Instant; limit: number }): Promise<number> {
    this.#assertAvailable()
    assertDatedBatch(input.limit, input.before)
    // One statement avoids double-counting events deleted by a concurrent pruner.
    const selected = this.#client
      .knexQuery()
      .from(MASQUERADE_EVENTS_TABLE)
      .select('id')
      .where('at', '<', input.before)
      .orderBy('at')
      .orderBy('id')
      .limit(input.limit)
    return Number(
      await this.#client.knexQuery().from(MASQUERADE_EVENTS_TABLE).whereIn('id', selected).delete()
    )
  }
}
