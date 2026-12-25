import { transition } from './helpers/sql_store.ts'
// The exported conformance suite must reject stores that break the documented contract.
// Each broken store wraps the memory store and changes one behaviour.
import { test } from '@japa/runner'
import { rejects } from 'node:assert/strict'
import { controlStoreConformance, MemoryControlStore } from '../src/testing/main.ts'
import type {
  CompareAndSetInput,
  ControlOutcomeEvent,
  ControlStore,
  ModeRow,
  OwnerKey,
} from '../src/types.ts'

function key(owner: OwnerKey): string {
  return JSON.stringify([owner.namespace, owner.actorId, owner.actorIncarnation])
}

class DelegatingStore implements ControlStore {
  inner = new MemoryControlStore()
  read(owner: OwnerKey) {
    return this.inner.read(owner)
  }
  compareAndSet(input: CompareAndSetInput) {
    return this.inner.compareAndSet(input)
  }
  recordControlOutcome(event: ControlOutcomeEvent) {
    return this.inner.recordControlOutcome(event)
  }
  expiredBatch(input: { now: string; limit: number }) {
    return this.inner.expiredBatch(input)
  }
  activeBatch(input: { limit: number }) {
    return this.inner.activeBatch(input)
  }
  pruneEvents(input: { before: string; limit: number }) {
    return this.inner.pruneEvents(input)
  }
}

class InsertionOrderBatches extends DelegatingStore {
  #order: string[] = []
  override async compareAndSet(input: CompareAndSetInput) {
    const outcome = await super.compareAndSet(input)
    if (outcome.status === 'applied' && !this.#order.includes(key(input.owner)))
      this.#order.push(key(input.owner))
    return outcome
  }
  #reorder(rows: ModeRow[], limit: number): ModeRow[] {
    return rows
      .sort((a, b) => this.#order.indexOf(key(a)) - this.#order.indexOf(key(b)))
      .slice(0, limit)
  }
  override async expiredBatch(input: { now: string; limit: number }) {
    return this.#reorder(await super.expiredBatch({ ...input, limit: 1000 }), input.limit)
  }
  override async activeBatch(input: { limit: number }) {
    return this.#reorder(await super.activeBatch({ limit: 1000 }), input.limit)
  }
}

class OutcomeCreatesRow extends DelegatingStore {
  override async recordControlOutcome(event: ControlOutcomeEvent) {
    await super.recordControlOutcome(event)
    if ((await this.read(event)) !== null) return
    const start = transition()
    const { namespace, actorId, actorIncarnation } = event
    const owner = { namespace, actorId, actorIncarnation }
    await super.compareAndSet({
      ...start,
      owner,
      next: { ...start.next, ...owner },
      event: { ...start.event, ...owner },
    })
  }
}

class KeepsCallerRow extends DelegatingStore {
  #rows = new Map<string, ModeRow>()
  override async compareAndSet(input: CompareAndSetInput) {
    const outcome = await super.compareAndSet(input)
    if (outcome.status === 'applied') this.#rows.set(key(input.owner), input.next)
    return outcome
  }
  override async read(owner: OwnerKey) {
    await super.read(owner)
    const row = this.#rows.get(key(owner))
    return row ? { ...row } : null
  }
}

class AcceptsTransitionOutcome extends DelegatingStore {
  override async recordControlOutcome(event: ControlOutcomeEvent) {
    await super.recordControlOutcome(event).catch(() => {})
  }
}

class IgnoresActiveAt extends DelegatingStore {
  override activeBatch(input: { limit: number }) {
    return this.inner.activeBatch({ limit: input.limit })
  }
}

class AcceptsAnyTransaction extends DelegatingStore {
  readForUpdate(owner: OwnerKey, _transaction: unknown) {
    return this.inner.read(owner)
  }
}

class ThrowsSynchronouslyOnNonTransaction extends DelegatingStore {
  readForUpdate(owner: OwnerKey, transaction: unknown) {
    if (transaction === null || typeof transaction !== 'object' || !('commit' in transaction))
      throw new TypeError('A host transaction is required')
    return this.inner.read(owner)
  }
}

test('conformance accepts a locking read that refuses a non-transaction synchronously', async () => {
  await controlStoreConformance.assert(async () => new ThrowsSynchronouslyOnNonTransaction())
})

for (const [name, Store, operator] of [
  ['batches in insertion order', InsertionOrderBatches, 'deepStrictEqual'],
  ['a control outcome that creates a row', OutcomeCreatesRow, 'strictEqual'],
  ["a row kept by the caller's reference", KeepsCallerRow, 'strictEqual'],
  ['a transition kind recorded as a control outcome', AcceptsTransitionOutcome, 'rejects'],
  ['an active batch that ignores activeAt', IgnoresActiveAt, 'deepStrictEqual'],
  ['a locking read that accepts any transaction', AcceptsAnyTransaction, 'rejects'],
] as const)
  test(`conformance rejects a store with ${name}`, async () => {
    await controlStoreConformance.assert(async () => new DelegatingStore())
    await rejects(() => controlStoreConformance.assert(async () => new Store()), {
      code: 'ERR_ASSERTION',
      operator,
    })
  })

class WrongAppliedAcknowledgement extends DelegatingStore {
  override async compareAndSet(input: CompareAndSetInput) {
    const result = await super.compareAndSet(input)
    return result.status === 'applied'
      ? { status: 'applied' as const, transitionId: 'wrong' }
      : result
  }
}

class ReachableTransitionsOnly extends DelegatingStore {
  override compareAndSet(input: CompareAndSetInput) {
    return this.read(input.owner).then((current) => {
      if ((current === null || current.state === 'idle') && input.next.state === 'idle')
        throw new Error('Unreachable idle transition')
      return super.compareAndSet(input)
    })
  }
}

class AcceptsAbsentStop extends DelegatingStore {
  override async compareAndSet(input: CompareAndSetInput) {
    if (input.expected === null && input.next.state === 'idle')
      return { status: 'applied' as const, transitionId: input.event.id }
    return super.compareAndSet(input)
  }
}

class ForgetsModeIdAfterPruning extends DelegatingStore {
  #ended = new Map<string, { eventId: string; modeId?: string }>()

  override async compareAndSet(input: CompareAndSetInput) {
    const ownerKey = key(input.owner)
    const previous = this.#ended.get(ownerKey)
    if (
      input.event.kind === 'started' &&
      previous &&
      previous.modeId === input.event.modeId &&
      !this.inner.events.some((event) => event.id === previous.eventId)
    ) {
      return { status: 'applied' as const, transitionId: input.event.id }
    }
    const result = await super.compareAndSet(input)
    if (result.status === 'applied' && input.next.state === 'idle')
      this.#ended.set(ownerKey, { eventId: input.event.id, modeId: input.event.modeId })
    return result
  }
}

for (const [name, Store, reason] of [
  [
    'accepts an absent-to-idle transition',
    AcceptsAbsentStop,
    /CAS rejects an absent-to-idle transition/,
  ],
  [
    'forgets the prior mode ID after pruning',
    ForgetsModeIdAfterPruning,
    /CAS rejects a reused mode ID after pruning audit records/,
  ],
] as const)
  test(`conformance detects a store that ${name}`, async ({ assert }) => {
    await assert.rejects(() => controlStoreConformance.assert(async () => new Store()), reason)
  })

class IgnoresStoppedTargetProjection extends DelegatingStore {
  override async compareAndSet(input: CompareAndSetInput) {
    const current = await this.read(input.owner)
    if (current?.state === 'active' && input.event.kind === 'stopped')
      return super.compareAndSet({
        ...input,
        event: { ...input.event, targetId: current.targetId },
      })
    return super.compareAndSet(input)
  }
}

test('conformance uses only reachable idle transitions', async () => {
  await controlStoreConformance.assert(async () => new ReachableTransitionsOnly())
})

test('conformance detects a store that ignores stopped target projection', async () => {
  await rejects(
    () => controlStoreConformance.assert(async () => new IgnoresStoppedTargetProjection()),
    { code: 'ERR_ASSERTION', operator: 'rejects' }
  )
})

test('conformance rejects an applied acknowledgement for another transition', async () => {
  await rejects(
    () => controlStoreConformance.assert(async () => new WrongAppliedAcknowledgement()),
    { code: 'ERR_ASSERTION', operator: 'strictEqual' }
  )
})
