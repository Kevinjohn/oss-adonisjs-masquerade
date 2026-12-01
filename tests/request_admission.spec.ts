import { test } from '@japa/runner'
import { admitOnce } from '../src/request_admission.ts'
import type { RequestAdmission } from '../src/types.ts'
import { rejects } from 'node:assert/strict'
import { fixture } from './helpers/core.ts'
import type { User } from './helpers/core.ts'

test('admitted context and view carry access only while active', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const internal = service as unknown as {
    [admitOnce](request: object): Promise<RequestAdmission<User>>
  }
  const idle = await internal[admitOnce]({})
  assert.notProperty(idle.context, 'access')
  assert.notProperty(idle.view, 'access')
  await f.start(service, {}, 'edit')
  const active = await internal[admitOnce]({})
  assert.equal(active.context.access, 'edit')
  assert.equal(active.view.isMasquerading && active.view.access, 'edit')
})

test('internal admission preserves Subject properties exposed by prototype getters', async ({
  assert,
}) => {
  class SubjectView {
    #model: User
    constructor(model: User) {
      this.#model = model
    }
    get id() {
      return this.#model.id
    }
    get incarnation() {
      return this.#model.incarnation
    }
    get user() {
      return this.#model
    }
  }
  const f = fixture()
  f.dependencies.authenticateActor = async () => new SubjectView(f.users.get('a')!)
  const inspectAccount = f.config.authority.inspectAccount
  f.config.authority.inspectAccount = async (id) => {
    const account = await inspectAccount(id)
    return account ? { ...account, subject: new SubjectView(account.subject.user) } : null
  }
  const service = await f.create()
  await f.start(service)
  const internal = service as unknown as {
    [admitOnce](request: object): Promise<RequestAdmission<User>>
  }
  const snapshot = await internal[admitOnce]({})
  for (const [subject, id] of [
    [snapshot.actor, 'a'],
    [snapshot.effective, 'b'],
  ] as const) {
    assert.equal(subject.id, id)
    assert.equal(subject.incarnation, id)
    assert.strictEqual(subject.user, f.users.get(id))
    assert.isTrue(Object.isFrozen(subject))
    assert.deepEqual(Object.keys(subject).sort(), ['id', 'incarnation', 'user'])
  }
})

test('internal admission freezes copied Subject shells and preserves native model references', async ({
  assert,
}) => {
  const f = fixture()
  const actor = { id: 'a', incarnation: 'a', user: f.users.get('a')! }
  f.dependencies.authenticateActor = async () => actor
  const service = await f.create()
  await f.start(service)
  const internal = service as unknown as {
    [admitOnce](request: object): Promise<RequestAdmission<User>>
  }
  const snapshot = await internal[admitOnce]({})
  assert.isTrue(Object.isFrozen(snapshot))
  for (const subject of [snapshot.actor, snapshot.effective]) {
    assert.isTrue(Object.isFrozen(subject))
    assert.isFalse(Reflect.set(subject, 'id', 'different'))
    assert.isFalse(Reflect.set(subject, 'incarnation', 'different'))
    assert.isFalse(Reflect.set(subject, 'user', {}))
    assert.isFalse(Object.isFrozen(subject.user))
  }
  assert.isFalse(Object.isFrozen(actor))
  assert.strictEqual(snapshot.actor.user, f.users.get('a'))
  assert.strictEqual(snapshot.effective.user, f.users.get('b'))
  snapshot.effective.user.privateData = 'mutable native model'
  assert.equal(f.users.get('b')!.privateData, 'mutable native model')
  assert.equal(snapshot.context.actorId, 'a')
  assert.equal(snapshot.context.effectiveId, 'b')
})

test('the admitted mode view retains its token and deadline after another request stops', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const active = await f.start(service)
  const internal = service as unknown as {
    [admitOnce](request: object): Promise<RequestAdmission<User>>
  }
  const request = {}
  const admitted = await internal[admitOnce](request)
  assert.deepEqual(admitted.view, active)
  await service.stop({}, { expectedContext: active.contextToken })
  const repeated = await internal[admitOnce](request)
  assert.deepEqual(repeated.view, active)
  assert.isTrue(Object.isFrozen(admitted.view))
  const fresh = await internal[admitOnce]({})
  const status = await service.status({})
  assert.deepEqual(fresh.view, status)
  assert.notDeepEqual(fresh.view, active)
})

for (const failure of ['blocked', 'unavailable'] as const) {
  test(`transaction guard returns a pending conflict, then preserves the ${failure} admission cause`, async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service, {}, 'edit')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = f.store.read.bind(f.store)
    f.store.read = async (owner) => {
      entered.resolve()
      await release.promise
      if (failure === 'unavailable') throw new Error('store offline')
      return read(owner)
    }
    const request = { denied: true }
    const resolution = service.resolve(request).catch((cause: unknown) => cause)
    await entered.promise
    try {
      await rejects(() => service.assertActiveInTransaction(request, {}), {
        code: 'E_MASQUERADE_CONTEXT_CHANGED',
      })
    } finally {
      release.resolve()
    }
    const cause = await resolution
    assert.propertyVal(
      cause as object,
      'code',
      failure === 'blocked' ? 'E_MASQUERADE_NOT_ALLOWED' : 'E_MASQUERADE_UNAVAILABLE'
    )
    for (const attempt of [
      () => service.assertActiveInTransaction(request, {}),
      () => service.resolveView(request),
      () => service.resolve(request),
    ])
      await rejects(attempt, (error: unknown) => error === cause)
    assert.equal(f.state.authenticateCount, 3)
    const stored = await read(f.owner)
    assert.equal(stored?.state, 'active')
  })
}
