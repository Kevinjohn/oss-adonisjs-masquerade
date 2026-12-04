import { test } from '@japa/runner'
import { errors as authErrors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import {
  authenticateRawActor,
  deriveAccountOwner,
  requireCanonicalId,
} from '../src/account_identity.ts'
import { errors } from '../index.ts'

const unavailable = { code: 'E_MASQUERADE_UNAVAILABLE' }

test('account owners use the canonical ID and the configured incarnation', ({ assert }) => {
  assert.deepEqual(deriveAccountOwner(7, {}, 'id'), { id: '7', incarnation: '7' })
  assert.deepEqual(deriveAccountOwner(7n, {}, 'id'), { id: '7', incarnation: '7' })
  assert.deepEqual(
    deriveAccountOwner('a', { epoch: 'e2' }, (user: { epoch: string }) => user.epoch),
    { id: 'a', incarnation: 'e2' }
  )
})

test('account owners fail closed on unusable IDs and incarnations', ({ assert }) => {
  for (const id of [1.5, Number.MAX_SAFE_INTEGER + 1, null, {}, '', 'x'.repeat(256)])
    assert.throws(() => requireCanonicalId(id), 'Masquerade is unavailable')
  for (const incarnation of ['', 'x'.repeat(129)]) {
    try {
      deriveAccountOwner('a', {}, () => incarnation)
      assert.fail('accepted an unusable incarnation')
    } catch (error) {
      assert.containSubset(error, unavailable)
    }
  }
})

test('an over-long identifier fails before the incarnation callback runs', ({ assert }) => {
  let calls = 0
  const incarnation = () => {
    calls++
    throw new Error('incarnation must not run')
  }
  assert.throws(
    () => deriveAccountOwner('x'.repeat(256), {}, incarnation),
    errors.E_MASQUERADE_AUTHORITY_FAILED
  )
  assert.equal(calls, 0)
})

test('raw actor authentication passes Auth 401 through and hides every other failure', async ({
  assert,
}) => {
  const unauthorized = new authErrors.E_UNAUTHORIZED_ACCESS('Missing credential', {
    guardDriverName: 'session',
  })
  let lookup: unknown
  let authentication: unknown
  let driverName = 'session'
  const names: string[] = []
  const ctx = {
    auth: {
      use: (name: string) => {
        names.push(name)
        if (lookup) throw lookup
        return {
          driverName,
          authenticate: async () => {
            if (authentication) throw authentication
            return { id: 'a' }
          },
        }
      },
    },
  } as unknown as HttpContext
  assert.deepEqual(await authenticateRawActor(ctx, 'web', 'session'), { id: 'a' })
  assert.deepEqual(names, ['web'])
  for (const [failure, stage] of [
    [unauthorized, 'lookup'],
    [unauthorized, 'authenticate'],
  ] as const) {
    lookup = stage === 'lookup' ? failure : undefined
    authentication = stage === 'authenticate' ? failure : undefined
    await assert.rejects(() => authenticateRawActor(ctx, 'web', 'session'), 'Missing credential')
  }
  for (const stage of ['lookup', 'authenticate', 'driver']) {
    lookup = stage === 'lookup' ? new Error('private') : undefined
    authentication = stage === 'authenticate' ? new Error('private') : undefined
    driverName = stage === 'driver' ? 'access_tokens' : 'session'
    await assert.rejects(
      () => authenticateRawActor(ctx, 'web', 'session'),
      errors.E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED
    )
  }
})
