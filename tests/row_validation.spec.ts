import { test } from '@japa/runner'
import { fixture, errorCode } from './helpers/core.ts'
import { requireValidModeRow } from '../src/row_validation.ts'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'
import { handleWithDefaultExceptionHandler } from './helpers/exception_handler.ts'
import { requestContext } from './helpers/http_context.ts'
import { sqlFixture, transition } from './helpers/sql_store.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { ModeRow } from '../src/types.ts'

test('access fails closed', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  const row = (await f.store.read(f.owner))!
  for (const access of [undefined, null, 'unknown'])
    assert.throws(
      () => requireValidModeRow({ ...row, access } as never, f.owner),
      'Masquerade is unavailable'
    )
  await service.stop({}, { expectedContext: active.contextToken })
  const idle = (await f.store.read(f.owner))!
  assert.throws(
    () => requireValidModeRow({ ...idle, access: 'view' } as never, f.owner),
    'Masquerade is unavailable'
  )
})

test('malformed store rows fail closed across status, controls and admission', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const original = f.store.read.bind(f.store)
  const row = (await original(f.owner))!
  for (const patch of [
    { revision: '1' },
    { revision: 0 },
    { revision: 1.5 },
    { revision: Infinity },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { state: 'unknown' },
    { revisionNonce: [row.revisionNonce] },
    { modeId: [row.modeId] },
    { lastTransitionId: [row.lastTransitionId] },
    { actorStampHash: [row.actorStampHash] },
    { targetStampHash: [row.targetStampHash] },
    { actorStampHash: 'secret' },
    { namespace: 'other' },
    { actorId: 'other' },
    { actorIncarnation: 'other' },
    { targetId: 'x'.repeat(256) },
    { targetIncarnation: 'x'.repeat(129) },
    { reason: 'x'.repeat(501) },
    { reason: ' untrimmed ' },
    { reason: '' },
    { startedAt: 'yesterday' },
    { expiresAt: row.startedAt },
    { updatedAt: '2026-02-30T00:00:00.000Z' },
  ]) {
    f.store.read = async () => ({ ...row, ...patch }) as never
    for (const operation of [
      () => service.status({}),
      () => service.resolve({}),
      () =>
        service.start(
          {},
          { targetId: 'c', reason: 'case', expectedContext: `${row.revision}.${row.revisionNonce}` }
        ),
      () => service.stop({}, { expectedContext: `${row.revision}.${row.revisionNonce}` }),
    ])
      assert.equal(await errorCode(operation), 'E_MASQUERADE_UNAVAILABLE')
    assert.deepEqual(await original(f.owner), row)
  }
  f.store.read = original
  const idle = await service.stop({}, { expectedContext: `${row.revision}.${row.revisionNonce}` })
  const idleRow = (await original(f.owner))!
  assert.throws(
    () => requireValidModeRow({ ...idleRow, reason: 'retained' } as never, f.owner),
    'Masquerade is unavailable'
  )
  assert.throws(
    () => requireValidModeRow({ ...idleRow, modeId: row.modeId } as never, f.owner),
    'Masquerade is unavailable'
  )
  assert.isFalse(idle.isMasquerading)
})

test('business middleware renders a generic unavailable response for a malformed stored row', async ({
  assert,
}) => {
  const f = fixture()
  await f.start(await f.create())
  const row = (await f.store.read(f.owner))!
  const corrupt = { ...row, revisionNonce: 'invalid' }
  f.store.read = async () => requireValidModeRow(corrupt, f.owner)
  const { ctx, responseState } = requestContext(f, { method: 'GET' })
  let handled = false
  await handleWithDefaultExceptionHandler(ctx, () =>
    new MasqueradeContextMiddleware().handle(ctx, async () => {
      handled = true
    })
  )
  assert.isFalse(handled)
  assert.equal(responseState.status, 503)
  assert.equal(responseState.headers.get('cache-control'), 'no-store')
  assert.deepEqual(responseState.json, {
    errors: [{ code: 'E_MASQUERADE_UNAVAILABLE', message: 'Masquerade is unavailable' }],
  })
})

test('an active row longer than the one-hour maximum fails closed', async ({ assert }) => {
  const f = fixture()
  await f.start(await f.create())
  const row = (await f.store.read(f.owner))!
  if (row.state !== 'active') throw new Error('Expected active')
  const startedAt = Date.parse(row.startedAt)
  const at = (offset: number) => new Date(startedAt + offset).toISOString()
  assert.deepEqual(requireValidModeRow({ ...row, expiresAt: at(3_600_000) }, f.owner), {
    ...row,
    expiresAt: at(3_600_000),
  })
  assert.throws(
    () => requireValidModeRow({ ...row, expiresAt: at(3_600_001) }, f.owner),
    'Masquerade is unavailable'
  )
})

test('a write whose owner breaks the persisted bounds is refused before anything commits', async ({
  assert,
}) => {
  const f = await sqlFixture()
  const memory = new MemoryControlStore()
  try {
    for (const store of [memory, f.store])
      for (const change of [
        { namespace: 'n'.repeat(129) },
        { namespace: '../other' },
        { actorId: 'a'.repeat(256) },
        { actorIncarnation: 'i'.repeat(129) },
      ]) {
        const start = transition()
        const owner = { ...start.owner, ...change }
        await assert.rejects(
          () =>
            store.compareAndSet({
              ...start,
              owner,
              next: { ...start.next, ...owner },
              event: { ...start.event, ...owner },
            }),
          'Masquerade is unavailable'
        )
        assert.isNull(await memory.read(owner))
      }
    assert.lengthOf(memory.events, 0)
    assert.lengthOf(await f.client.from('masquerade_modes'), 0)
    assert.lengthOf(await f.client.from('masquerade_events'), 0)
  } finally {
    await f.cleanup()
  }
})

test('a row stored under the v0.11 rules stays readable', ({ assert }) => {
  // Literal values, so a later change to start input rules cannot rewrite this fixture.
  const row: ModeRow = {
    namespace: 'users.v1:main',
    actorId: 'a'.repeat(255),
    actorIncarnation: 'i'.repeat(128),
    revision: 7,
    revisionNonce: '0123456789abcdef0123456789abcdef',
    lastTransitionId: '9b2f6c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b',
    updatedAt: '2025-06-01T10:00:00.000Z',
    state: 'active',
    access: 'edit',
    modeId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    targetId: 't'.repeat(255),
    targetIncarnation: 'v'.repeat(128),
    actorStampHash: 'a'.repeat(64),
    targetStampHash: 'b'.repeat(64),
    reason: `Ticket 42:\tline one\nline two ${'\u00e9'.repeat(470)}`,
    startedAt: '2025-06-01T09:00:00.000Z',
    expiresAt: '2025-06-01T10:00:00.000Z',
  }
  assert.deepEqual(requireValidModeRow(row, row), row)
})
