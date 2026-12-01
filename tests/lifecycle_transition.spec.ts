import { test } from '@japa/runner'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { CompareAndSetInput, ControlStore, ModeRow } from '../src/types.ts'
import { endingTransition, sqlFixture, transition } from './helpers/sql_store.ts'

for (const backend of ['memory', 'Lucid'] as const) {
  test(`${backend} rejects illegal lifecycle edges and unrotated start identity`, async ({
    assert,
  }) => {
    const sql = backend === 'Lucid' ? await sqlFixture() : undefined
    const store: ControlStore = sql?.store ?? new MemoryControlStore()
    const start = transition()
    const end = endingTransition(start.next)
    const { owner } = start

    async function rejection(input: CompareAndSetInput, row: ModeRow | null) {
      await assert.rejects(() => store.compareAndSet(input), 'Masquerade is unavailable')
      assert.deepEqual(await store.read(owner), row)
    }

    try {
      await rejection(
        {
          ...end,
          expected: null,
          next: { ...end.next, revision: 1 },
          event: { ...end.event, revision: 1 },
        },
        null
      )
      const started = await store.compareAndSet(start)
      assert.equal(started.status, 'applied')
      const next = transition(2)
      await rejection(
        {
          ...next,
          owner,
          next: { ...next.next, ...owner, revisionNonce: 'b'.repeat(32) },
          event: { ...next.event, ...owner },
        },
        start.next
      )

      const stopped = await store.compareAndSet(end)
      assert.equal(stopped.status, 'applied')
      const restart = transition(3)
      const validRestart: CompareAndSetInput & { next: typeof restart.next } = {
        ...restart,
        owner,
        next: { ...restart.next, ...owner, revisionNonce: 'b'.repeat(32) },
        event: { ...restart.event, ...owner },
      }
      const wrongEnding = endingTransition(validRestart.next)
      await rejection(
        {
          ...wrongEnding,
          expected: 2,
          next: { ...wrongEnding.next, revision: 3 },
          event: { ...wrongEnding.event, revision: 3 },
        },
        end.next
      )
      const earlier = '2025-12-31T23:59:59.999Z'
      for (const invalid of [
        {
          next: { ...validRestart.next, updatedAt: earlier },
          event: { ...validRestart.event, at: earlier },
        },
        {
          next: { ...validRestart.next, revisionNonce: end.next.revisionNonce },
          event: validRestart.event,
        },
        {
          next: { ...validRestart.next, modeId: start.next.modeId },
          event: { ...validRestart.event, modeId: start.next.modeId },
        },
      ])
        await rejection({ ...validRestart, ...invalid }, end.next)

      // An unchanged millisecond is valid; each accepted transition still rotates the nonce.
      const restarted = await store.compareAndSet(validRestart)
      assert.equal(restarted.status, 'applied')
      assert.deepEqual(await store.read(owner), validRestart.next)
      if (sql) assert.lengthOf(await sql.client.from('masquerade_events'), 3)
    } finally {
      await sql?.cleanup()
    }
  })
}

for (const backend of ['memory', 'Lucid'] as const) {
  test(`${backend} rejects reuse of the ended mode ID after pruning its audit events`, async ({
    assert,
  }) => {
    const sql = backend === 'Lucid' ? await sqlFixture() : undefined
    const store: ControlStore = sql?.store ?? new MemoryControlStore()
    const start = transition()
    const end = endingTransition(start.next)
    const { owner } = start

    try {
      await store.compareAndSet(start)
      await store.compareAndSet(end)
      assert.equal(await store.pruneEvents({ before: '2027-01-01T00:00:00.000Z', limit: 2 }), 2)
      assert.deepEqual(await store.read(owner), end.next)

      const restart = transition(3)
      const fresh = {
        ...restart,
        owner,
        next: { ...restart.next, ...owner, revisionNonce: 'b'.repeat(32) },
        event: { ...restart.event, ...owner },
      }
      const endedModeId = start.next.modeId
      await assert.rejects(
        () =>
          store.compareAndSet({
            ...fresh,
            next: { ...fresh.next, modeId: endedModeId },
            event: { ...fresh.event, modeId: endedModeId },
          }),
        'Masquerade is unavailable'
      )
      assert.deepEqual(await store.read(owner), end.next)
      const restarted = await store.compareAndSet(fresh)
      assert.equal(restarted.status, 'applied')
      assert.deepEqual(await store.read(owner), fresh.next)
    } finally {
      await sql?.cleanup()
    }
  })
}
