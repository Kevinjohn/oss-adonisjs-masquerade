import { resolveCallbacks } from '../src/callback_registration.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { test } from '@japa/runner'
import { MasqueradeCallbackRegistration, errors } from '../index.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { ControlStore, MasqueradePermissions } from '../src/types.ts'
import type { User } from './helpers/core.ts'
import { nativeRuntimeFixture } from './helpers/native_runtime.ts'

/** A store the web environment accepts, so boot builds the runtime. */
function hostStore(): ControlStore {
  const memory = new MemoryControlStore()
  return {
    read: memory.read.bind(memory),
    compareAndSet: memory.compareAndSet.bind(memory),
    recordControlOutcome: memory.recordControlOutcome.bind(memory),
  } as unknown as ControlStore
}

function permissions(calls = { count: 0 }): MasqueradePermissions<User, unknown> {
  return {
    canMasquerade: async () => {
      calls.count++
      return true
    },
  }
}

test.group('Masquerade callback registry', () => {
  test('registered callbacks reach the runtime built at boot', async ({ assert }) => {
    const calls = { count: 0 }
    let registry: MasqueradeCallbackRegistration | undefined
    const f = await nativeRuntimeFixture({
      callbacks: true,
      store: hostStore(),
      register: (callbacks, native) => {
        registry = callbacks
        callbacks.register(async () => ({ native, permissions: permissions(calls) }))
      },
    })
    try {
      await f.app.boot()
      assert.instanceOf(registry, MasqueradeCallbackRegistration)
      assert.strictEqual(await f.app.container.make(MasqueradeCallbackRegistration), registry)
      assert.strictEqual(await f.app.container.make(NativeAdapter), f.native)
      const runtime = await f.app.container.make('masquerade.runtime')
      assert.equal(runtime.config.authority.namespace, 'test')
      assert.equal(runtime.config.authority.guard, 'web')
      assert.isTrue(await runtime.config.permissions.canMasquerade({} as never))
      assert.equal(calls.count, 1)
    } finally {
      await f.app.terminate()
    }
  })

  test('rejects a non-function without consuming registration', async ({ assert }) => {
    const registry = new MasqueradeCallbackRegistration()
    assert.throws(
      () => registry.register('Peter Parker' as never),
      'Masquerade callback factory must be a function'
    )
    const callbacks = {}
    registry.register(() => callbacks)
    assert.strictEqual(await registry[resolveCallbacks](), callbacks)
  })

  test('shares one pending failure and retries the registered factory', async ({ assert }) => {
    const registry = new MasqueradeCallbackRegistration()
    const callbacks = {}
    const first = Promise.withResolvers<never>()
    let calls = 0
    registry.register(() => (++calls === 1 ? first.promise : callbacks))
    const pending = registry[resolveCallbacks]()
    const concurrent = registry[resolveCallbacks]()
    assert.strictEqual(concurrent, pending)
    const outcomes = Promise.allSettled([pending, concurrent])
    first.reject(new Error('Peter Parker callback unavailable'))
    const settled = await outcomes
    assert.deepEqual(
      settled.map(({ status }) => status),
      ['rejected', 'rejected']
    )
    assert.equal(calls, 1)
    assert.strictEqual(await registry[resolveCallbacks](), callbacks)
    assert.strictEqual(await registry[resolveCallbacks](), callbacks)
    assert.equal(calls, 2)
  })

  test('a second registration throws', async ({ assert }) => {
    const registry = new MasqueradeCallbackRegistration()
    registry.register(() => ({}))
    assert.throws(
      () => registry.register(() => ({})),
      'Masquerade callbacks are already registered'
    )
  })

  test('a config that passes everything works with nothing registered; later registration throws', async ({
    assert,
  }) => {
    const f = await nativeRuntimeFixture({ store: hostStore() })
    try {
      await f.app.boot()
      assert.strictEqual(await f.app.container.make(NativeAdapter), f.native)
      const runtime = await f.app.container.make('masquerade.runtime')
      assert.equal(runtime.config.authority.namespace, 'test')
      const registry = await f.app.container.make(MasqueradeCallbackRegistration)
      assert.throws(
        () => registry.register(() => ({})),
        'Masquerade callbacks must be registered before masquerade.runtime is first resolved'
      )
    } finally {
      await f.app.terminate()
    }
  })

  test('retries transient callback failures through the native and runtime bindings', async ({
    assert,
  }) => {
    let calls = 0
    const f = await nativeRuntimeFixture({
      callbacks: true,
      store: hostStore(),
      register: (registry, native) =>
        registry.register(() => {
          if (++calls < 4) throw new Error('Diana Prince callback unavailable')
          return { native, permissions: permissions() }
        }),
    })
    try {
      await assert.rejects(() => f.app.boot(), 'Diana Prince callback unavailable')
      await assert.rejects(
        () => f.app.container.make(NativeAdapter),
        'Diana Prince callback unavailable'
      )
      await assert.rejects(
        () => f.app.container.make('masquerade.runtime'),
        'Diana Prince callback unavailable'
      )
      const runtime = await f.app.container.make('masquerade.runtime')
      assert.strictEqual(await f.app.container.make('masquerade.runtime'), runtime)
      assert.strictEqual(await f.app.container.make(NativeAdapter), f.native)
      assert.equal(calls, 4)
    } finally {
      await f.app.terminate()
    }
  })

  test('a field supplied in both places throws naming it', async ({ assert }) => {
    const policyTwice = await nativeRuntimeFixture({
      store: hostStore(),
      register: (registry) => registry.register(() => ({ permissions: permissions() })),
    })
    try {
      await assert.rejects(
        () => policyTwice.app.boot(),
        'Masquerade permissions are supplied by both config/masquerade.ts and MasqueradeCallbackRegistration'
      )
    } finally {
      await policyTwice.app.terminate()
    }
    const nativeTwice = await nativeRuntimeFixture({
      store: hostStore(),
      register: (registry, native) => registry.register(() => ({ native: { ...native } })),
    })
    try {
      await assert.rejects(
        () => nativeTwice.app.boot(),
        'Masquerade native is supplied by both NativeAdapter and MasqueradeCallbackRegistration'
      )
    } finally {
      await nativeTwice.app.terminate()
    }
  })

  test('a required field missing from both places throws the configuration error', async ({
    assert,
  }) => {
    const noPolicy = await nativeRuntimeFixture({
      callbacks: true,
      store: hostStore(),
      register: (registry, native) => registry.register(() => ({ native })),
    })
    try {
      const error = await noPolicy.app.boot().catch((caught: unknown) => caught)
      assert.instanceOf(error, errors.E_MASQUERADE_INVALID_CONFIGURATION)
      assert.equal(
        (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_CONFIGURATION>).code,
        'E_MASQUERADE_INVALID_CONFIGURATION'
      )
      assert.equal(
        (error as InstanceType<typeof errors.E_MASQUERADE_INVALID_CONFIGURATION>).field,
        'permissions'
      )
    } finally {
      await noPolicy.app.terminate()
    }
    const noNative = await nativeRuntimeFixture({ callbacks: true, store: hostStore() })
    try {
      await assert.rejects(
        () => noNative.app.boot(),
        'Masquerade needs a native adapter: bind NativeAdapter or register one through MasqueradeCallbackRegistration'
      )
    } finally {
      await noNative.app.terminate()
    }
  })
})
