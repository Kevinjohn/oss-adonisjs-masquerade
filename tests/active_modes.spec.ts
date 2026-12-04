import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { listActiveModes, MAX_ACTIVE_MODE_LIMIT } from '../src/active_modes.ts'
import { errors } from '../index.ts'
import { errorCode, fixture } from './helpers/core.ts'

test.group('active mode listing', () => {
  test('lists active modes without their reason', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    assert.deepEqual(await listActiveModes(f.config, f.dependencies), [])
    await f.start(service)
    const modes = await listActiveModes(f.config, f.dependencies)
    const row = await f.store.read(f.owner)
    assert.deepEqual(modes, [
      {
        namespace: 'test',
        actorId: 'a',
        actorIncarnation: 'a',
        targetId: 'b',
        access: 'view',
        startedAt: row!.state === 'active' ? row!.startedAt : '',
        expiresAt: row!.state === 'active' ? row!.expiresAt : '',
        revision: row!.revision,
      },
    ])
    assert.notProperty(modes[0], 'reason')
  })

  test('omits expired candidates at the deadline without clearing or rotating them', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const active = await f.start(service)
    if (!active.isMasquerading) throw new Error('Expected an active mode')
    const before = await f.store.read(f.owner)
    f.state.now += 1
    await f.start(service, { actorId: 'c' })
    f.state.now = Date.parse(active.expiresAt)
    const result = await listActiveModes(f.config, f.dependencies)
    assert.deepEqual(
      result.map((row) => row.actorId),
      ['c']
    )
    assert.deepEqual(await f.store.read(f.owner), before)
    assert.lengthOf(f.store.events, 2)
  })

  test('uses the same cutoff for the store and a legacy adapter result', async ({ assert }) => {
    const f = fixture()
    await f.start(await f.create())
    const lapsed = (await f.store.read(f.owner))!
    assert.equal(lapsed.state, 'active')
    if (lapsed.state !== 'active') throw new Error('Expected an active mode')
    const cutoff = lapsed.expiresAt
    let reads = 0

    f.store.activeBatch = async (input) => {
      assert.equal(input.activeAt, cutoff)
      return [lapsed]
    }
    const result = await listActiveModes(f.config, {
      environment: 'test',
      clock: () => new Date(Date.parse(cutoff) - reads++),
    })
    assert.deepEqual(result, [])
    assert.equal(reads, 1)
  })

  test('bounds the listing and passes the limit to the store', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const limits: number[] = []
    const activeBatch = f.store.activeBatch.bind(f.store)
    f.store.activeBatch = async (input) => {
      limits.push(input.limit)
      return activeBatch(input)
    }
    assert.lengthOf(await listActiveModes(f.config, f.dependencies, { limit: 1 }), 1)
    assert.lengthOf(await listActiveModes(f.config, f.dependencies), 2)
    assert.deepEqual(limits, [1, 50])
    for (const limit of [0, MAX_ACTIVE_MODE_LIMIT + 1, 1.5])
      await assert.rejects(
        () => listActiveModes(f.config, f.dependencies, { limit }),
        InvalidArgumentsException
      )
  })

  test('fails closed on a store without activeBatch or with an oversized batch', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const activeBatch = f.store.activeBatch.bind(f.store)
    f.store.activeBatch = async () => [
      ...(await activeBatch({ limit: 10 })),
      ...(await activeBatch({ limit: 10 })),
    ]
    assert.equal(
      await errorCode(() => listActiveModes(f.config, f.dependencies, { limit: 1 })),
      'E_MASQUERADE_UNAVAILABLE'
    )
    Object.defineProperty(f.store, 'activeBatch', { value: undefined })
    let missing: unknown
    try {
      await listActiveModes(f.config, f.dependencies)
    } catch (error) {
      missing = error
    }
    assert.instanceOf(missing, errors.E_MASQUERADE_INVALID_STORE)
    assert.equal((missing as { field?: string }).field, 'store.activeBatch')
  })
})

test('a batch row with an unsafe namespace fails closed in listing and prune', async ({
  assert,
}) => {
  const { pruneMasquerade } = await import('../src/prune.js')
  const f = fixture()
  await f.start(await f.create())
  const row = (await f.store.read(f.owner))!
  const unsafe = { ...row, namespace: '../other' }
  f.store.activeBatch = async () => [unsafe]
  f.store.expiredBatch = async () => [unsafe]
  f.store.read = async () => unsafe
  assert.equal(
    await errorCode(() => listActiveModes(f.config, f.dependencies)),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.equal(
    await errorCode(() => pruneMasquerade(f.config, f.dependencies)),
    'E_MASQUERADE_UNAVAILABLE'
  )
})

test('a non-active batch candidate fails closed in listing and prune', async ({ assert }) => {
  const { pruneMasquerade } = await import('../src/prune.js')
  const f = fixture()
  const service = await f.create()
  await f.start(service)
  const active = (await f.store.read(f.owner))!
  const status = await service.status({ actorId: 'a' })
  await service.stop({ actorId: 'a' }, { expectedContext: status.contextToken })
  const idle = (await f.store.read(f.owner))!
  f.store.activeBatch = async () => [idle]
  f.store.expiredBatch = async () => [idle]
  f.store.read = async () => active
  assert.equal(
    await errorCode(() => listActiveModes(f.config, f.dependencies)),
    'E_MASQUERADE_UNAVAILABLE'
  )
  assert.equal(
    await errorCode(() => pruneMasquerade(f.config, f.dependencies)),
    'E_MASQUERADE_UNAVAILABLE'
  )
})
