import { test } from '@japa/runner'
import { endingTransition, sqlFixture, transition } from './helpers/sql_store.ts'

test('fresh modes and events tables enforce lifecycle constraints at the database boundary', async ({
  assert,
}) => {
  const f = await sqlFixture()
  try {
    const start = transition()
    const started = await f.store.compareAndSet(start)
    assert.equal(started.status, 'applied')
    const modes = f.client.from('masquerade_modes')
    const events = f.client.from('masquerade_events')
    for (const invalid of [
      { state: 'other' },
      { access: 'other' },
      { access: null },
      { mode_id: null },
      { ended_mode_fingerprint: 'a'.repeat(64) },
      { target_id: null },
      { target_incarnation: null },
      { actor_stamp_hash: null },
      { target_stamp_hash: null },
      { started_at: null },
      { expires_at: null },
      { expires_at: start.next.startedAt },
    ])
      await assert.rejects(() => modes.clone().update(invalid), /check constraint/i)

    for (const invalid of [
      { kind: 'other' },
      { access: 'other' },
      { access: null },
      { mode_id: null },
      { target_id: null },
      { target_incarnation: null },
      { kind: 'control_noop' },
      { kind: 'stop_denied', reason: 'Support request' },
    ])
      await assert.rejects(() => events.clone().update(invalid), /check constraint/i)

    const end = endingTransition(start.next)
    const stopped = await f.store.compareAndSet(end)
    assert.equal(stopped.status, 'applied')
    for (const invalid of [
      { mode_id: start.next.modeId },
      { ended_mode_fingerprint: null },
      { ended_mode_fingerprint: 'short' },
      { access: 'view' },
      { target_id: 'peter-parker' },
      { reason: 'Support request' },
      { started_at: start.next.startedAt },
    ])
      await assert.rejects(() => modes.clone().update(invalid), /check constraint/i)

    const [persisted] = await modes.select('mode_id')
    assert.isNull(persisted.mode_id)
    assert.lengthOf(await events, 2)
  } finally {
    await f.cleanup()
  }
})
