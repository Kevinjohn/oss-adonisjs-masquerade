import { test } from '@japa/runner'
import { errors, symbols } from '@adonisjs/auth'
import { tokensGuard } from '@adonisjs/auth/access_tokens'
import type { AccessTokensUserProviderContract } from '@adonisjs/auth/types/access_tokens'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import { EffectiveSessionGuard } from '../src/auth/effective_session_guard.ts'
import { EffectiveAccessTokensGuard } from '../src/auth/effective_access_tokens_guard.ts'
import { effectiveAccessTokensGuard } from '../src/auth/main.ts'
import { contextEnforcement } from '../src/integration/context_enforcement.ts'
import { errorCode } from './helpers/core.ts'
import { errors as masqueradeErrors } from '../index.ts'
import { bootEffectiveGuards, rawGuardConfig } from './helpers/effective_guard_boot.ts'

test('effective token factory preserves nominal users without inferring actor token metadata', ({
  assert,
  expectTypeOf,
}) => {
  class User {
    #id = 'target'
    get id() {
      return this.#id
    }
  }
  // This configuration is inspected only by the type checker; no provider method is invoked.
  const configured = effectiveAccessTokensGuard(
    tokensGuard({ provider: {} as AccessTokensUserProviderContract<User> }),
    { guard: 'api' }
  )
  type Factory = Awaited<ReturnType<typeof configured.resolver>>
  type EffectiveUser = Awaited<ReturnType<ReturnType<Factory>['authenticate']>>
  function acceptsEffectiveUser(user: EffectiveUser): User {
    // @ts-expect-error The effective user does not acquire the raw actor's currentAccessToken.
    void user.currentAccessToken
    return user
  }
  expectTypeOf<EffectiveUser>().toEqualTypeOf<User>()
  assert.equal(acceptsEffectiveUser(new User()).id, 'target')
})

test('default effective token facade uses selected token actor and target, never cookie actor', async ({
  assert,
}) => {
  const cookie = { id: 'cookie' }
  const token = { id: 'token', currentAccessToken: { id: 1 } }
  const target = { id: 'target' }
  const raw = {
    [symbols.GUARD_KNOWN_EVENTS]: undefined,
    driverName: 'access_tokens',
    isAuthenticated: true,
    authenticate: async () => token,
    // A native guard that no longer holds a credential fails its own check.
    check: async () => false,
    authenticateAsClient: async () => ({}),
  } as unknown as GuardContract<typeof token>
  const names: string[] = []
  const ctx = {
    route: { middleware: { all: () => [{ name: 'auth', args: [{ guards: ['api_effective'] }] }] } },
    auth: {
      use: (name: string) => {
        names.push(name)
        return name === 'web' ? { authenticate: async () => cookie } : raw
      },
    },
    containerResolver: {
      make: async () => ({
        selectGuard: () => ({ kind: 'effective', raw: 'api' }),
        admit: async () => ({ context: { isMasquerading: true }, effective: { user: target } }),
      }),
    },
  } as unknown as HttpContext
  const effective = new EffectiveAccessTokensGuard(ctx, raw, 'api')
  // Without view-only and sensitive() are unenforced: the target is refused.
  assert.equal(await errorCode(() => effective.authenticate()), 'E_MASQUERADE_UNAVAILABLE')
  assert.isFalse(effective.isAuthenticated)
  contextEnforcement.markContextEnforced(ctx)
  assert.deepEqual(await effective.authenticate(), target)
  assert.deepEqual(names, ['api'])
  raw.isAuthenticated = false
  assert.isFalse(await effective.check())
  assert.isUndefined(effective.user)
  assert.isUndefined(effective.context)
})

test('default silent auth on an explicit raw api route chooses api, not cookie', async ({
  assert,
}) => {
  const token = { id: 'token', currentAccessToken: { id: 1 } }
  const raw = {
    driverName: 'access_tokens',
    isAuthenticated: true,
    authenticate: async () => token,
  } as GuardContract<typeof token>
  const names: string[] = []
  const ctx = {
    auth: {
      use: (name: string) => {
        names.push(name)
        return raw
      },
    },
    containerResolver: { make: async () => ({ selectGuard: () => ({ kind: 'raw', raw: 'api' }) }) },
  } as unknown as HttpContext
  const effective = new EffectiveAccessTokensGuard(ctx, raw, 'api')
  assert.deepEqual(await effective.authenticate(), token)
  assert.deepEqual(names, ['api'])
})

test('token facade on a public route authenticates its own token guard, not the primary cookie guard', async ({
  assert,
}) => {
  const token = { id: 'token', currentAccessToken: { id: 1 } }
  const raw = {
    driverName: 'access_tokens',
    isAuthenticated: true,
    authenticate: async () => token,
  } as GuardContract<typeof token>
  const names: string[] = []
  const ctx = {
    route: { middleware: { all: () => [] } },
    auth: {
      use: (name: string) => {
        names.push(name)
        return name === 'web' ? { authenticate: async () => ({ id: 'cookie' }) } : raw
      },
    },
    containerResolver: {
      make: async () => ({ selectGuard: () => ({ kind: 'none', raw: 'web' }) }),
    },
  } as unknown as HttpContext
  const effective = new EffectiveAccessTokensGuard(ctx, raw, 'api')
  assert.deepEqual(await effective.authenticate(), token)
  assert.notInclude(names, 'web')
})

test('token facade check, getUserOrFail and failure reset match the native token guard', async ({
  assert,
}) => {
  const actor = { id: 'actor', currentAccessToken: { id: 1 } }
  const target = { id: 'target' }
  let credential = false
  let failure: Error | undefined
  const raw = {
    [symbols.GUARD_KNOWN_EVENTS]: undefined,
    driverName: 'access_tokens',
    isAuthenticated: true,
    authenticate: async () => {
      if (!credential)
        throw new errors.E_UNAUTHORIZED_ACCESS('Unauthorized access', {
          guardDriverName: 'access_tokens',
        })
      return actor
    },
    authenticateAsClient: async () => ({}),
  } as unknown as GuardContract<typeof actor>
  const ctx = {
    route: { middleware: { all: () => [{ name: 'auth', args: [{ guards: ['api_effective'] }] }] } },
    auth: { use: () => raw },
    containerResolver: {
      make: async () => ({
        selectGuard: () => ({ kind: 'effective', raw: 'api' }),
        admit: async () => {
          if (failure) throw failure
          await raw.authenticate()
          return { context: { isMasquerading: true }, effective: { user: target } }
        },
      }),
    },
  } as unknown as HttpContext
  contextEnforcement.markContextEnforced(ctx)
  const effective = new EffectiveAccessTokensGuard(ctx, raw, 'api')
  assert.throws(() => effective.getUserOrFail(), 'No effective user is authenticated')
  assert.isFalse(await effective.check())
  assert.isTrue(effective.authenticationAttempted)
  assert.throws(() => effective.getUserOrFail(), 'Unauthorized access')
  credential = true
  assert.isTrue(await effective.check())
  assert.strictEqual(effective.getUserOrFail(), target)
  failure = new masqueradeErrors.E_MASQUERADE_CONTEXT_CHANGED()
  await assert.rejects(() => effective.check(), 'Masquerade context changed')
  assert.isUndefined(effective.user)
  assert.isFalse(effective.isAuthenticated)
})

test('token facade rejects a raw guard that is not an access_tokens guard', ({ assert }) => {
  assert.throws(
    () =>
      new EffectiveAccessTokensGuard(
        {} as HttpContext,
        { driverName: 'session' } as GuardContract<unknown>,
        'web'
      ),
    'Masquerade requires a native access_tokens guard'
  )
})

test('the effective token guard needs a raw guard name that differs from its own', async ({
  assert,
}) => {
  const raw = { resolver: async () => () => ({ driverName: 'access_tokens' }) } as never
  for (const options of [undefined, {}, { guard: '' }, { guard: 7 }])
    assert.throws(
      () => effectiveAccessTokensGuard(raw, options as never),
      'A raw access-token guard name is required'
    )
  await assert.rejects(
    () => effectiveAccessTokensGuard(raw, { guard: 'api' }).resolver('api', {} as never),
    'Configure distinct raw and effective access-token guards'
  )
  const factory = await effectiveAccessTokensGuard(raw, { guard: 'api' }).resolver(
    'api_effective',
    {} as never
  )
  assert.isFunction(factory)
})

test('context holds the admitted view-as context only when the effective guard was selected', async ({
  assert,
}) => {
  const token = { id: 'token', currentAccessToken: { id: 1 } }
  const target = { id: 'target' }
  const context = { isMasquerading: true, effectiveId: 'target' }
  const raw = {
    driverName: 'access_tokens',
    isAuthenticated: true,
    authenticate: async () => token,
  } as GuardContract<typeof token>
  let selection: { kind: string; raw?: string } = { kind: 'effective', raw: 'api' }
  const ctx = {
    auth: { use: () => raw },
    containerResolver: {
      make: async () => ({
        selectGuard: () => selection,
        admit: async () => ({ context, effective: { user: target } }),
      }),
    },
  } as unknown as HttpContext
  contextEnforcement.markContextEnforced(ctx)
  const guard = new EffectiveAccessTokensGuard(ctx, raw, 'api')
  assert.isUndefined(guard.context)
  assert.deepEqual(await guard.authenticate(), target)
  assert.strictEqual(guard.context, context as never)
  for (const other of [{ kind: 'raw', raw: 'api' }, { kind: 'ambiguous' }]) {
    selection = other
    assert.deepEqual(await guard.authenticate(), token)
    assert.isUndefined(guard.context)
  }
})

for (const driver of ['session', 'access_tokens'] as const) {
  test(`the ${driver} facade coalesces overlapping native authentication on a public route`, async ({
    assert,
  }) => {
    const actor = { id: 'diana-prince' }
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const names: string[] = []
    let runtimeResolutions = 0
    const raw = {
      driverName: driver,
      async authenticate() {
        entered.resolve()
        await release.promise
        return actor
      },
    } as GuardContract<typeof actor>
    const ctx = {
      auth: {
        use(name: string) {
          names.push(name)
          return raw
        },
      },
      containerResolver: {
        async make() {
          runtimeResolutions++
          return { selectGuard: () => ({ kind: 'none', raw: 'primary' }) }
        },
      },
    } as unknown as HttpContext
    const guard =
      driver === 'session'
        ? new EffectiveSessionGuard('native', ctx, raw)
        : new EffectiveAccessTokensGuard(ctx, raw, 'native')
    const authentication = guard.authenticate()
    const check = guard.check()
    await entered.promise
    try {
      assert.isTrue(guard.authenticationAttempted)
      assert.isFalse(guard.isAuthenticated)
      assert.isUndefined(guard.user)
    } finally {
      release.resolve()
    }
    assert.strictEqual(await authentication, actor)
    assert.isTrue(await check)
    assert.strictEqual(guard.user, actor)
    assert.deepEqual(names, ['native'])
    assert.equal(runtimeResolutions, 1)
  })
}

test('boot refuses an effective token guard that wraps another registered raw guard', async ({
  assert,
}) => {
  const { effectiveSessionGuard } = await import('../src/auth/define_config.ts')
  const web = rawGuardConfig()
  const api = rawGuardConfig()
  const admin = rawGuardConfig()
  const session = { web, web_effective: effectiveSessionGuard(web), api }
  await assert.rejects(
    () =>
      bootEffectiveGuards(
        { ...session, admin, api_effective: effectiveAccessTokensGuard(admin, { guard: 'api' }) },
        'web_effective'
      ),
    'Effective masquerade guard api_effective wraps the raw guard registered as admin, but authenticates through raw guard api'
  )
  const documented = await bootEffectiveGuards(
    { ...session, api_effective: effectiveAccessTokensGuard(api, { guard: 'api' }) },
    'web_effective'
  )
  assert.equal(documented.effectiveRawGuards.api_effective, 'api')
  const inline = await bootEffectiveGuards(
    { ...session, api_effective: effectiveAccessTokensGuard(rawGuardConfig(), { guard: 'api' }) },
    'web_effective'
  )
  assert.equal(inline.effectiveRawGuards.api_effective, 'api')
})
