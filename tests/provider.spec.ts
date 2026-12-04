import { IgnitorFactory } from '@adonisjs/core/factories'
import { test } from '@japa/runner'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { MemoryControlStore } from '../src/testing/main.ts'
import type { ControlStore } from '../src/types.ts'
import { nativeRuntimeFixture } from './helpers/native_runtime.ts'

/** A store the web environment accepts, so the runtime builds outside tests. */
function hostStore(): ControlStore {
  const memory = new MemoryControlStore()
  return {
    read: memory.read.bind(memory),
    compareAndSet: memory.compareAndSet.bind(memory),
    recordControlOutcome: memory.recordControlOutcome.bind(memory),
  } as unknown as ControlStore
}

test('the provider registers in a bare application without side effects', async ({ assert }) => {
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({ rcFileContents: { providers: [() => import('../providers/masquerade_provider.js')] } })
    .create(new URL('../', import.meta.url))
  const app = ignitor.createApp('web')
  await app.init()
  await app.boot()
  assert.isTrue(app.isBooted)
  await app.terminate()
})

test('the runtime and fallback native adapter are singletons that retry a failed build', async ({
  assert,
}) => {
  const f = await nativeRuntimeFixture({
    callbacks: true,
    failedStoreOpens: 1,
    store: hostStore(),
    register: (registry, native) =>
      registry.register(() => ({
        native,
        permissions: { canMasquerade: async () => true },
      })),
  })
  const runtimes: unknown[] = []
  const adapters: unknown[] = []
  f.app.container.resolving('masquerade.runtime', (runtime) => {
    runtimes.push(runtime)
  })
  f.app.container.resolving(NativeAdapter, (adapter) => {
    adapters.push(adapter)
  })
  try {
    await f.app.boot()
    await assert.rejects(
      () => f.app.container.make('masquerade.runtime'),
      'Masquerade is unavailable'
    )
    const runtime = await f.app.container.make('masquerade.runtime')
    assert.strictEqual(await f.app.container.make('masquerade.runtime'), runtime)
    assert.strictEqual(await f.app.container.make(NativeAdapter), f.native)
    assert.strictEqual(await f.app.container.make(NativeAdapter), f.native)
    assert.equal(f.storeCreations(), 2)
    // Container hooks run once per singleton build, never on a cached resolution.
    assert.deepEqual(runtimes, [runtime])
    assert.deepEqual(adapters, [f.native])
  } finally {
    await f.app.terminate()
  }
})
