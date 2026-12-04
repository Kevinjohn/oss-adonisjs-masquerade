import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { advanceRevision, commitTransition } from '../src/mode_transition.ts'
import { fixture } from './helpers/core.ts'
import { transition } from './helpers/sql_store.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { CompareAndSetInput } from '../src/types.ts'

test('an applied outcome for another transition is an unknown commit, never applied', async ({
  assert,
}) => {
  const f = fixture()
  const input = { event: { id: 'expected' } } as CompareAndSetInput
  for (const outcome of [
    { status: 'applied', transitionId: 'other' },
    { status: 'indeterminate', transitionId: 'expected' },
    undefined,
  ]) {
    const store = { compareAndSet: async () => outcome } as never
    await assert.rejects(
      () => commitTransition(store, f.dependencies, input),
      errors.E_MASQUERADE_UNKNOWN_COMMIT as never
    )
  }
  assert.deepEqual(f.observed, [])
  const store = { compareAndSet: async () => ({ status: 'conflict' }) } as never
  assert.equal(await commitTransition(store, f.dependencies, input), 'conflict')
})

test('a saturated revision is an invalid transition and a throwing store is unavailable', async ({
  assert,
}) => {
  const f = fixture()
  assert.throws(
    () => advanceRevision({ revision: Number.MAX_SAFE_INTEGER } as never),
    errors.E_MASQUERADE_INVALID_TRANSITION
  )
  const store = {
    compareAndSet: async () => {
      throw new Error('store failed')
    },
  } as never
  const input = { event: { id: 'expected' } } as CompareAndSetInput
  await assert.rejects(
    () => commitTransition(store, f.dependencies, input),
    errors.E_MASQUERADE_STORE_UNAVAILABLE
  )
})

test('a transition the store refuses as invalid keeps its class', async ({ assert }) => {
  const f = fixture()
  const store = new MemoryControlStore()
  const input = transition()
  await assert.rejects(
    () =>
      commitTransition(store, f.dependencies, {
        ...input,
        event: { ...input.event, revision: input.event.revision + 1 },
      }),
    errors.E_MASQUERADE_INVALID_TRANSITION
  )
})
