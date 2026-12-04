import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import type {
  ActiveBatchOptions,
  AuditEvent,
  ControlOutcomeEvent,
  CompareAndSetInput,
  ControlStore,
  Instant,
  ModeRow,
  OwnerKey,
  CasOutcome,
  SkippedModeOwner,
} from '../types.ts'
import { randomUUID } from 'node:crypto'
import { fingerprintModeId, validateTransition } from '../transition_validation.ts'
import { assertControlOutcome } from '../control_outcome_validation.ts'
import { requireValidModeRow } from '../row_validation.ts'
import { assertBatchLimit, assertDatedBatch, MAX_PRUNE_BATCH_SIZE } from '../store_batch_input.ts'

function key(owner: OwnerKey): string {
  return JSON.stringify([owner.namespace, owner.actorId, owner.actorIncarnation])
}
function ownerOf({ namespace, actorId, actorIncarnation }: ModeRow): SkippedModeOwner {
  return { namespace, actorId, actorIncarnation }
}
function batchKey(row: ModeRow): string[] {
  return [row.updatedAt, row.namespace, row.actorId, row.actorIncarnation]
}
function compareKeys(a: string[], b: string[]): number {
  for (const [index, value] of a.entries())
    if (value !== b[index]) return value < b[index]! ? -1 : 1
  return 0
}
/**
 * Test-only atomic in-process implementation. Never use as a deployment store.
 *
 * @example
 * ```ts
 * import { MemoryControlStore } from '@kevinjohn/adonisjs-masquerade/testing'
 *
 * const store = new MemoryControlStore()
 * const owner = { namespace: 'users', actorId: 'support-operator', actorIncarnation: '1' }
 * const row = await store.read(owner)
 * ```
 */
export class MemoryControlStore implements ControlStore {
  readonly testOnly = true
  #rows = new Map<string, { row: ModeRow; endedModeFingerprint: string | null }>()
  #events: AuditEvent[] = []
  get events(): AuditEvent[] {
    return structuredClone(this.#events)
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
    return structuredClone(this.#rows.get(key(owner))?.row ?? null)
  }
  /**
   * Refuse host transactions. Use Lucid to test a locking read and transaction rollback.
   *
   * @example
   * ```ts
   * await assert.rejects(() => store.readForUpdate(owner, trx))
   * ```
   */
  async readForUpdate(_owner: OwnerKey, _transaction: unknown): Promise<never> {
    throw new InvalidArgumentsException('MemoryControlStore does not support host transactions')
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
    // The same row checks as the Lucid store, so tests cannot pass with rows a database rejects.
    requireValidModeRow(input.next, input.owner)
    const ownerKey = key(input.owner)
    const previous = this.#rows.get(ownerKey)
    const current = previous?.row ?? null
    if ((current?.revision ?? null) !== input.expected) return { status: 'conflict' }
    const endedModeFingerprint = validateTransition(input, current, previous?.endedModeFingerprint)
    if (this.#events.some((event) => event.id === input.event.id))
      throw new RuntimeException('Duplicate audit event ID')
    const next = structuredClone(input.next)
    const event = structuredClone(input.event)
    this.#rows.set(ownerKey, { row: next, endedModeFingerprint })
    this.#events.push(event)
    return { status: 'applied', transitionId: event.id }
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
    assertControlOutcome(event)
    if (this.#events.some((existing) => existing.id === event.id))
      throw new RuntimeException('Duplicate audit event ID')
    this.#events.push(structuredClone(event))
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
    assertDatedBatch(input.limit, input.now)
    return structuredClone(
      [...this.#rows.values()]
        .map(({ row }) => row)
        .filter(
          (row) =>
            row.state === 'active' &&
            row.expiresAt <= input.now &&
            row.updatedAt <= input.now &&
            row.revision < Number.MAX_SAFE_INTEGER
        )
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .slice(0, Math.min(input.limit, MAX_PRUNE_BATCH_SIZE))
    )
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
    if (activeAt === undefined) assertBatchLimit(limit)
    else assertDatedBatch(limit, activeAt)
    // The Lucid store's order and skip rules: oldest update first, then owner key.
    const rows = [...this.#rows.values()]
      .map(({ row }) => row)
      .filter(
        (row) => row.state === 'active' && (activeAt === undefined || row.expiresAt > activeAt)
      )
      .sort((a, b) => compareKeys(batchKey(a), batchKey(b)))
    const active: ModeRow[] = []
    let through: string[] | undefined
    for (const row of rows) {
      if (row.revision >= Number.MAX_SAFE_INTEGER) continue
      try {
        requireValidModeRow(row, row)
      } catch {
        onSkipped?.(ownerOf(row))
        continue
      }
      active.push(row)
      if (active.length === limit) {
        through = batchKey(row)
        break
      }
    }
    // Saturated revisions do not consume candidate slots. Report them within the scanned range.
    for (const row of rows)
      if (
        row.revision >= Number.MAX_SAFE_INTEGER &&
        (!through || compareKeys(batchKey(row), through) <= 0)
      )
        onSkipped?.(ownerOf(row))
    return structuredClone(active)
  }
  /**
   * Store a row as given, without validation, to reproduce a row another writer left behind.
   *
   * @example
   * ```ts
   * store.seed({ ...activeRow, revision: Number.MAX_SAFE_INTEGER })
   * ```
   */
  seed(row: ModeRow): void {
    // An idle row records a fingerprint of the mode it ended, so a later start can proceed.
    const endedModeFingerprint = row.state === 'idle' ? fingerprintModeId(randomUUID()) : null
    this.#rows.set(key(row), { row: structuredClone(row), endedModeFingerprint })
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
    assertDatedBatch(input.limit, input.before)
    const selected = this.#events
      .filter((event) => event.at < input.before)
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
      .slice(0, input.limit)
    const ids = new Set(selected.map((event) => event.id))
    this.#events = this.#events.filter((event) => !ids.has(event.id))
    return ids.size
  }
}
