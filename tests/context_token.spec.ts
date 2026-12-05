import { test } from '@japa/runner'
import { buildContextToken, requireContext } from '../src/context_token.ts'
import {
  CONTEXT_FIELD,
  CONTEXT_HEADER,
  isSafeMethod,
  needsContextToken,
  readContextToken,
} from '../src/http/context_protocol.ts'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'
import { contextEnforcement } from '../src/integration/context_enforcement.ts'
import { errorCode, fixture } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'

test('absent tokens are deterministic and length-framed owner-bound', ({ assert }) => {
  const owner = fixture().owner
  const token = buildContextToken(owner, null)
  assert.equal(buildContextToken(owner, null), token)
  for (const alternative of [
    { ...owner, actorId: 'b' },
    { ...owner, namespace: 'other' },
    { ...owner, actorIncarnation: 'new' },
    { namespace: 'te', actorId: 'sta', actorIncarnation: 'a' },
  ])
    assert.notEqual(buildContextToken(alternative, null), token)
})

test('bounded malformed tokens require context while valid wrong owner tokens are stale', async ({
  assert,
}) => {
  const f = fixture()
  const service = await f.create()
  const idle = await service.status({})
  for (const token of [
    '',
    'x',
    '0.' + 'a'.repeat(32),
    '1.' + 'a'.repeat(64),
    '01.' + 'a'.repeat(32),
    '-1.' + 'a'.repeat(32),
    '9007199254740992.' + 'a'.repeat(32),
    '0.' + 'a'.repeat(200),
  ]) {
    assert.equal(
      await errorCode(() =>
        service.start({}, { targetId: 'b', reason: 'case', expectedContext: token })
      ),
      'E_MASQUERADE_CONTEXT_REQUIRED'
    )
  }
  assert.throws(
    () => requireContext(buildContextToken({ ...f.owner, actorId: 'b' }, null), idle.contextToken),
    'Masquerade context changed'
  )
})

test('A to idle to A rotates nonce and never revives old tokens', async ({ assert }) => {
  const f = fixture()
  const service = await f.create()
  const first = await f.start(service)
  const idle = await service.stop({}, { expectedContext: first.contextToken })
  const second = await f.start(service)
  assert.notEqual(second.contextToken, first.contextToken)
  for (const token of [idle.contextToken, first.contextToken])
    assert.equal(
      await errorCode(() => service.stop({}, { expectedContext: token })),
      'E_MASQUERADE_CONTEXT_CHANGED'
    )
})

test('shared context protocol reads headers, form fields, conflicts and safe methods', ({
  assert,
}) => {
  assert.equal(CONTEXT_HEADER, 'X-Masquerade-Context')
  assert.equal(CONTEXT_FIELD, '_masqueradeContext')

  for (const method of ['GET', 'get', 'HEAD', 'head', 'OPTIONS', 'options'])
    assert.isTrue(isSafeMethod(method))
  for (const method of ['POST', 'post', 'PUT', 'PATCH', 'DELETE'])
    assert.isFalse(isSafeMethod(method))

  const requestWith = (method: string, header?: string, body: unknown = {}) => ({
    request: {
      method: () => method,
      header: (name: string) => (name === CONTEXT_HEADER ? header : undefined),
      body: () => body,
    },
  })

  assert.deepEqual(readContextToken(requestWith('POST', 'h-token', {})), {
    token: 'h-token',
    conflict: false,
  })
  assert.deepEqual(
    readContextToken(requestWith('POST', undefined, { [CONTEXT_FIELD]: 'f-token' })),
    {
      token: 'f-token',
      conflict: false,
    }
  )
  assert.deepEqual(readContextToken(requestWith('POST', 'same', { [CONTEXT_FIELD]: 'same' })), {
    token: 'same',
    conflict: false,
  })
  assert.deepEqual(readContextToken(requestWith('POST', 'a', { [CONTEXT_FIELD]: 'b' })), {
    token: undefined,
    conflict: true,
  })
  assert.deepEqual(readContextToken(requestWith('POST', undefined, {})), {
    token: undefined,
    conflict: false,
  })
  assert.deepEqual(readContextToken(requestWith('POST', undefined, null)), {
    token: undefined,
    conflict: false,
  })
  assert.deepEqual(readContextToken(requestWith('POST', undefined, ['a'])), {
    token: undefined,
    conflict: false,
  })
  assert.deepEqual(readContextToken(requestWith('POST', undefined, { [CONTEXT_FIELD]: 123 })), {
    token: 123,
    conflict: false,
  })

  assert.isFalse(needsContextToken(requestWith('GET')))
  assert.isTrue(needsContextToken(requestWith('GET', 'stale')))
  assert.isTrue(needsContextToken(requestWith('GET', '')))
  assert.isTrue(needsContextToken(requestWith('POST')))
  assert.isTrue(needsContextToken(requestWith('DELETE', 'tok')))
})

test('context enforcement backstop and middleware agree on every method and header combination', async ({
  assert,
}) => {
  const middleware = new MasqueradeContextMiddleware()
  const methods = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']
  const headers: Array<string | undefined> = [undefined, '', '0.' + 'f'.repeat(64)]

  for (const method of methods) {
    for (const header of headers) {
      const f = fixture()
      const backstopReq = requestContext(f, { method, header, body: {} })
      let backstopRequired = false
      try {
        contextEnforcement.assertContextEnforced(backstopReq.ctx, { isMasquerading: false })
      } catch {
        backstopRequired = true
      }

      const middlewareReq = requestContext(f, { method, header, body: {} })
      let middlewareRejected = false
      try {
        await middleware.handle(middlewareReq.ctx, async () => {})
      } catch {
        middlewareRejected = true
      }

      assert.equal(
        backstopRequired,
        needsContextToken(backstopReq.ctx),
        `backstop mismatch for ${method} header=${String(header)}`
      )
      assert.equal(
        middlewareRejected,
        backstopRequired,
        `middleware/backstop mismatch for ${method} header=${String(header)}`
      )
    }
  }
})
