import { defineConfig } from '../src/define_config.ts'
import { errors } from '../index.ts'
import type { PruneOptions, PruneResult } from '../index.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { Kernel } from '@adonisjs/core/ace'
import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { getCommand, getMetaData } from './helpers/commands.ts'
import { pruneMasquerade } from '../src/prune.ts'
import { fixture } from './helpers/core.ts'
import { bindBootedRuntime } from './helpers/booted_runtime.ts'
import { nativeRuntimeFixture } from './helpers/native_runtime.ts'
import { fakeMasquerade, MemoryControlStore } from '../src/testing/main.ts'
import type { ControlStore } from '../src/types.ts'

function createIgnitor(config: ReturnType<typeof fixture>['config']) {
  return new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      config: { masquerade: defineConfig(config) },
      rcFileContents: {
        commands: [() => import('./helpers/commands.js')],
        providers: [() => import('@adonisjs/core/providers/app_provider')],
      },
    })
    .create(new URL('../', import.meta.url))
}

async function captureAce<T>(run: () => Promise<T>) {
  const output: string[] = []
  const originalWrite = process.stdout.write
  const originalErrorWrite = process.stderr.write
  const originalExitCode = process.exitCode
  const previousNodeEnvironment = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  process.stdout.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    output.push(String(chunk))
    return originalWrite.call(process.stdout, chunk, ...(args as []))
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    output.push(String(chunk))
    return originalErrorWrite.call(process.stderr, chunk, ...(args as []))
  }) as typeof process.stderr.write
  try {
    const result = await run()
    return { result, output: output.join('') }
  } finally {
    process.stdout.write = originalWrite
    process.stderr.write = originalErrorWrite
    process.exitCode = originalExitCode
    if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnvironment
  }
}

test.group('masquerade:prune Ace command', () => {
  test('is discoverable through the package command loader', async ({ assert }) => {
    const metadata = await getMetaData()
    const command = await getCommand(metadata[0]!)
    const { default: PruneCommand } = await import('../commands/prune.js')
    assert.equal(metadata[0]?.commandName, 'masquerade:prune')
    assert.equal(metadata[0]?.flags.find((flag) => flag.flagName === 'batch-size')?.type, 'number')
    assert.equal(command, PruneCommand)
  })

  test('executes through Ace with the native application services', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    let resolveListenerError!: (error: unknown) => void
    const listenerRejected = new Promise<unknown>((resolve) => {
      resolveListenerError = resolve
    })
    const { output, result } = await captureAce(async () => {
      await createIgnitor(f.config)
        .ace()
        .configure(async (app) => {
          await app.boot()
          const emitter = (await app.container.make('emitter')) as unknown as {
            on(event: string, listener: () => void): void
            onError(callback: (event: string, error: unknown, data: unknown) => void): void
          }
          emitter.onError((_event, error) => resolveListenerError(error))
          emitter.on('masquerade:expired', () => {
            throw new Error('expiry listener rejected')
          })
        })
        .handle(['masquerade:prune', '--batch-size=1'])
      return process.exitCode
    })
    assert.equal(result, 0)
    assert.include(output, 'Expired 1 mode(s); deleted 0 event(s).')
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
    const listenerError = await listenerRejected
    assert.equal((listenerError as Error).message, 'expiry listener rejected')
    assert.equal(f.store.events.find((event) => event.kind === 'expired')?.outcomeCode, 'expired')
  })

  test('says when retention stopped at the batch cap', async ({ assert }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    f.store.pruneEvents = async ({ limit }) => limit
    const { output, result } = await captureAce(async () => {
      await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=1'])
      return process.exitCode
    })
    assert.equal(result, 0)
    assert.include(output, 'Expired 0 mode(s); deleted 100 event(s).')
    assert.include(output, 'Expired audit events remain. Run masquerade:prune again.')
  })

  test('reuses the store the runtime opened', async ({ assert }) => {
    const f = fixture()
    await f.start(await f.create())
    let opens = 0
    const config = {
      ...f.config,
      store: async () => {
        opens++
        return f.store
      },
    }
    const { output, result } = await captureAce(async () => {
      await createIgnitor(config)
        .ace()
        .configure(async (app) => {
          await app.boot()
          await bindBootedRuntime(app, config)
        })
        .handle(['masquerade:prune'])
      return process.exitCode
    })
    assert.equal(result, 0)
    assert.include(output, 'Expired 1 mode(s); deleted 0 event(s).')
    assert.equal(opens, 1)
  })

  test('reports confirmed partial progress and fails after a later read error', async ({
    assert,
  }) => {
    const f = fixture()
    f.config.retention = { days: 1 }
    await f.start(await f.create())
    f.state.now += 2 * 86_400_000
    const candidate = (await f.store.read(f.owner))!
    const read = f.store.read.bind(f.store)
    f.store.expiredBatch = async () => [candidate, candidate]
    let reads = 0
    f.store.read = async (owner) => {
      if (++reads === 2) throw new Error('later read failed')
      return read(owner)
    }
    const { output, result } = await captureAce(async () => {
      await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=2'])
      return process.exitCode
    })
    assert.equal(result, 1)
    assert.lengthOf(
      output.match(
        /Prune failed during read: confirmed expired 1 mode\(s\); confirmed deleted 1 event\(s\)\./g
      ) ?? [],
      1
    )
    assert.include(output, 'Cause: Error: later read failed')
    assert.notInclude(output, 'Masquerade is unavailable')
    assert.notInclude(output, 'may also have committed')
    const persisted = await read(f.owner)
    assert.equal(persisted?.state, 'idle')
    assert.deepEqual(
      f.store.events.map((event) => event.kind),
      ['expired']
    )
    f.store.read = read
    assert.deepEqual(await pruneMasquerade(f.config, f.dependencies), {
      expired: 0,
      eventsDeleted: 0,
      retentionDrained: true,
    })
  })

  test('reports uncertainty once and returns the typed failure from Kernel.exec', async ({
    assert,
  }) => {
    const f = fixture()
    await f.start(await f.create())
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    f.store.compareAndSet = async (input) => {
      await compareAndSet(input)
      return { status: 'indeterminate', transitionId: input.event.id }
    }

    const { output, result: command } = await captureAce(async () => {
      const app = createIgnitor(f.config).createApp('console')
      await app.init()
      await app.boot()
      await app.start(() => {})
      try {
        const kernel = new Kernel(app)
        kernel.addLoader(() => import('./helpers/commands.js'))
        return await kernel.exec('masquerade:prune', [])
      } finally {
        await app.terminate()
      }
    })

    assert.equal(command.exitCode, 1)
    assert.instanceOf(command.error, errors.E_MASQUERADE_PRUNE_PROGRESS)
    const error = command.error as InstanceType<typeof errors.E_MASQUERADE_PRUNE_PROGRESS>
    assert.equal(error.code, 'E_MASQUERADE_UNAVAILABLE')
    assert.equal(error.phase, 'expiry_commit')
    assert.deepEqual(error.completed, { expired: 0, eventsDeleted: 0 })
    assert.isTrue(error.indeterminate)
    assert.include(
      output,
      'Prune failed during expiry_commit: confirmed expired 0 mode(s); confirmed deleted 0 event(s). The failed operation may also have committed.'
    )
    assert.include(
      output,
      'Cause: UnknownCommitException (E_MASQUERADE_UNAVAILABLE): Masquerade is unavailable'
    )
    assert.lengthOf(output.match(/Prune failed during/g) ?? [], 1)
    const persisted = await f.store.read(f.owner)
    assert.equal(persisted?.state, 'idle')
  })

  test('reports a malformed row separately from a later store failure in the same pass', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const first = (await f.store.read(f.owner))!
    const second = (await f.store.read({ ...f.owner, actorId: 'c', actorIncarnation: 'c' }))!
    const corrupt = { ...first, revisionNonce: 'broken' }
    f.store.expiredBatch = async () => [first, second]
    f.store.read = async (owner) => {
      if (owner.actorId === first.actorId) return corrupt
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
    }

    const { output, result } = await captureAce(async () => {
      await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=2'])
      return process.exitCode
    })
    assert.equal(result, 1)
    assert.include(
      output,
      'Prune failed during read: confirmed expired 0 mode(s); confirmed deleted 0 event(s).'
    )
    assert.include(output, 'Cause: ECONNRESET: connection reset')
    assert.include(output, 'Earlier row(s) were also skipped during malformed_row.')
  })

  test('reports a malformed-row-only pass with its malformed phase and cause', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const first = (await f.store.read(f.owner))!
    const second = (await f.store.read({ ...f.owner, actorId: 'c', actorIncarnation: 'c' }))!
    const read = f.store.read.bind(f.store)
    const corrupt = { ...first, revisionNonce: 'broken' }
    f.store.expiredBatch = async () => [first, second]
    f.store.read = async (owner) => (owner.actorId === first.actorId ? corrupt : read(owner))

    const { output, result } = await captureAce(async () => {
      await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=2'])
      return process.exitCode
    })
    assert.equal(result, 1)
    assert.include(
      output,
      'Prune failed during malformed_row: confirmed expired 1 mode(s); confirmed deleted 0 event(s).'
    )
    assert.include(output, 'Cause: E_MASQUERADE_INVALID_MODE_ROW: Masquerade is unavailable')
    assert.notInclude(output, 'Earlier row(s) were also skipped')
  })

  test('reports unadvanceable_row causes with their specific UnavailableException subclass', async ({
    assert,
  }) => {
    // Revision exhaustion
    {
      const f = fixture()
      const service = await f.create()
      await f.start(service)
      const active = (await f.store.read(f.owner))!
      const exhausted = { ...active, revision: Number.MAX_SAFE_INTEGER }
      f.store.expiredBatch = async () => [exhausted]
      f.store.read = async () => exhausted

      const { output, result } = await captureAce(async () => {
        await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=1'])
        return process.exitCode
      })
      assert.equal(result, 1)
      assert.include(
        output,
        'Prune failed during unadvanceable_row: confirmed expired 0 mode(s); confirmed deleted 0 event(s).'
      )
      assert.include(
        output,
        'Cause: InvalidTransitionException (E_MASQUERADE_UNAVAILABLE): Masquerade is unavailable'
      )
    }

    // Clock skew (row updated in the future)
    {
      const f = fixture()
      const service = await f.create()
      await f.start(service)
      const active = (await f.store.read(f.owner))!
      const futureRow = {
        ...active,
        updatedAt: new Date(Date.now() + 3_600_000).toISOString(),
      }
      f.store.expiredBatch = async () => [futureRow]
      f.store.read = async () => futureRow

      const { output, result } = await captureAce(async () => {
        await createIgnitor(f.config).ace().handle(['masquerade:prune', '--batch-size=1'])
        return process.exitCode
      })
      assert.equal(result, 1)
      assert.include(
        output,
        'Prune failed during unadvanceable_row: confirmed expired 0 mode(s); confirmed deleted 0 event(s).'
      )
      assert.include(
        output,
        'Cause: ClockInvalidException (E_MASQUERADE_UNAVAILABLE): Masquerade is unavailable'
      )
    }
  })

  test('lets Ace render invalid batch-size failures', async ({ assert }) => {
    const { output, result } = await captureAce(async () => {
      await createIgnitor(fixture().config).ace().handle(['masquerade:prune', '--batch-size=0'])
      return process.exitCode
    })
    assert.equal(result, 1)
    assert.include(output, '--batch-size must be an integer from 1 to 1000')
    assert.notInclude(output, 'Prune failed during')
  })
})

test.group('MasqueradeRuntime.prune', (group) => {
  group.each.setup(() => {
    const environment = process.env.NODE_ENV
    process.env.NODE_ENV = 'test'
    return () => {
      if (environment === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = environment
    }
  })

  /** An expired mode whose `started` event is past retention, in an application of its own. */
  async function bootExpiredMode(cleanup: (callback: () => Promise<void>) => void) {
    const f = fixture()
    f.config.retention = { days: 1 }
    await f.start(await f.create())
    const opens: unknown[] = []
    const source: { store: ControlStore } = { store: f.store }
    f.config.store = async () => {
      opens.push(source.store)
      return source.store
    }
    const logged: unknown[] = []
    f.config.logger = { info: (event) => void logged.push(event), error: () => {} }
    const app = createIgnitor(f.config).createApp('web')
    await app.init()
    await app.boot()
    cleanup(() => app.terminate())
    await bindBootedRuntime(app, f.config)
    const emitted: unknown[] = []
    const emitter = await app.container.make('emitter')
    emitter.on('masquerade:expired', (event) => void emitted.push(event))
    return {
      ...f,
      runtime: await app.container.make('masquerade.runtime'),
      emitted,
      logged,
      opens,
      source,
    }
  }

  test('does what masquerade:prune does', async ({ assert, cleanup, expectTypeOf }) => {
    // Two expired modes, one event past retention and one inside it; a pass takes one mode.
    const seed = async (f: ReturnType<typeof fixture>) => {
      f.config.retention = { days: 1 }
      const service = await f.create()
      await f.start(service)
      f.state.now = Date.now() - 3_600_000
      await f.start(service, { actorId: 'c' })
    }
    const called = fixture()
    await seed(called)
    const app = createIgnitor(called.config).createApp('web')
    await app.init()
    await app.boot()
    cleanup(() => app.terminate())
    await bindBootedRuntime(app, called.config)
    const runtime = await app.container.make('masquerade.runtime')
    expectTypeOf(runtime.prune).toEqualTypeOf<(options?: PruneOptions) => Promise<PruneResult>>()
    assert.deepEqual(await runtime.prune({ batchSize: 1 }), {
      expired: 1,
      eventsDeleted: 1,
      retentionDrained: true,
    })

    const commanded = fixture()
    await seed(commanded)
    const { output, result } = await captureAce(async () => {
      await createIgnitor(commanded.config).ace().handle(['masquerade:prune', '--batch-size=1'])
      return process.exitCode
    })
    assert.equal(result, 0)
    assert.include(output, 'Expired 1 mode(s); deleted 1 event(s).')

    for (const { store } of [called, commanded]) {
      assert.deepEqual(
        store.events.map(({ kind, actorId }) => [kind, actorId]),
        [
          ['started', 'c'],
          ['expired', 'a'],
        ]
      )
      const live = await store.activeBatch({ limit: 10 })
      assert.deepEqual(
        live.map((row) => row.actorId),
        ['c']
      )
    }
  })

  test('measures expiry and retention from the given instant', async ({ assert, cleanup }) => {
    const f = await bootExpiredMode(cleanup)
    assert.deepEqual(await f.runtime.prune({ now: new Date('2026-01-01T00:00:00.000Z') }), {
      expired: 0,
      eventsDeleted: 0,
      retentionDrained: true,
    })
    // Nothing is due in a mode started now, until the pass is told it is two days later.
    const live = fixture()
    live.config.retention = { days: 1 }
    live.state.now = Date.now()
    await live.start(await live.create())
    const app = createIgnitor(live.config).createApp('web')
    await app.init()
    await app.boot()
    cleanup(() => app.terminate())
    await bindBootedRuntime(app, live.config)
    const runtime = await app.container.make('masquerade.runtime')
    assert.deepInclude(await runtime.prune(), { expired: 0, eventsDeleted: 0 })
    assert.deepInclude(await runtime.prune({ now: new Date(Date.now() + 2 * 86_400_000) }), {
      expired: 1,
      eventsDeleted: 1,
    })
  })

  test('uses the opened store, emitter and logger of its own application', async ({
    assert,
    cleanup,
  }) => {
    const first = await bootExpiredMode(cleanup)
    const second = await bootExpiredMode(cleanup)
    await first.runtime.prune()
    assert.lengthOf(first.opens, 1)
    assert.lengthOf(first.logged, 1)
    assert.lengthOf(first.emitted, 1)
    assert.lengthOf(second.emitted, 0)
    const untouched = await second.store.read(second.owner)
    assert.equal(untouched?.state, 'active')
  })

  test('rejects with the confirmed counts after a partial failure', async ({ assert, cleanup }) => {
    const f = await bootExpiredMode(cleanup)
    f.store.expiredBatch = async () => {
      throw new Error('batch failed')
    }
    try {
      await f.runtime.prune()
      assert.fail('prune should reject')
    } catch (error) {
      if (!(error instanceof errors.E_MASQUERADE_PRUNE_PROGRESS)) throw error
      assert.equal(error.phase, 'expired_batch')
      assert.deepEqual(error.completed, { expired: 0, eventsDeleted: 1 })
      assert.equal((error.cause as Error).message, 'batch failed')
      assert.isFalse(error.indeterminate)
    }
  })

  test('reopens the store for the next pass after a store failure', async ({ assert, cleanup }) => {
    const failures: ((store: ReturnType<typeof fixture>['store']) => void)[] = [
      (store) => {
        store.expiredBatch = async () => {
          throw new Error('connection closed')
        }
      },
      // The write reports an uncertain outcome instead of rejecting.
      (store) => {
        store.compareAndSet = async ({ event }) => ({
          status: 'indeterminate',
          transitionId: event.id,
        })
      },
    ]
    for (const breakStore of failures) {
      const f = await bootExpiredMode(cleanup)
      const { expiredBatch, compareAndSet } = f.store
      breakStore(f.store)
      await assert.rejects(() => f.runtime.prune(), errors.E_MASQUERADE_PRUNE_PROGRESS)
      assert.lengthOf(f.opens, 1)
      Object.assign(f.store, { expiredBatch, compareAndSet })
      assert.deepInclude(await f.runtime.prune(), { expired: 1 })
      assert.lengthOf(f.opens, 2)
    }
  })

  test('rejects as an outage when the failed store cannot be reopened', async ({
    assert,
    cleanup,
  }) => {
    const f = await bootExpiredMode(cleanup)
    f.store.expiredBatch = async () => {
      throw new Error('connection closed')
    }
    await assert.rejects(() => f.runtime.prune(), errors.E_MASQUERADE_PRUNE_PROGRESS)
    Object.defineProperty(f.source, 'store', {
      get: () => {
        throw new Error('database unavailable')
      },
    })
    await assert.rejects(() => f.runtime.prune(), errors.E_MASQUERADE_STORE_UNAVAILABLE)
  })

  test('prunes and recovers through the provider and an installed fake', async ({
    assert,
    cleanup,
  }) => {
    const f = await nativeRuntimeFixture()
    await f.app.boot()
    cleanup(() => f.app.terminate())
    const runtime = await f.app.container.make('masquerade.runtime')
    using fake = await fakeMasquerade(f.app, { status: async () => assert.fail('not called') })
    void fake
    const { expiredBatch } = f.store
    f.store.expiredBatch = async () => {
      throw new Error('connection closed')
    }
    await assert.rejects(() => runtime.prune(), errors.E_MASQUERADE_PRUNE_PROGRESS)
    f.store.expiredBatch = expiredBatch
    const opens = f.storeCreations()
    assert.deepInclude(await runtime.prune(), { expired: 0 })
    assert.equal(f.storeCreations(), opens + 1)
  })

  test('keeps the store when it is healthy', async ({ assert, cleanup }) => {
    const reject = (error: Error) => async () => {
      throw error
    }
    for (const [phase, override] of [
      ['malformed_candidate', { expiredBatch: async () => [{}] }],
      ['malformed_row', { read: reject(new errors.E_MASQUERADE_INVALID_MODE_ROW()) }],
      ['expiry_commit', { compareAndSet: reject(new errors.E_MASQUERADE_INVALID_TRANSITION()) }],
      ['event_retention', { pruneEvents: reject(new InvalidArgumentsException('refused')) }],
    ] as const) {
      const f = await bootExpiredMode(cleanup)
      const { expiredBatch, read, compareAndSet, pruneEvents } = f.store
      Object.assign(f.store, override)
      const error: unknown = await f.runtime.prune().then(
        () => assert.fail('prune should reject'),
        (cause: unknown) => cause
      )
      if (!(error instanceof errors.E_MASQUERADE_PRUNE_PROGRESS)) throw error
      assert.equal(error.phase, phase)
      Object.assign(f.store, { expiredBatch, read, compareAndSet, pruneEvents })
      assert.deepInclude(await f.runtime.prune(), { expired: 1 })
      assert.lengthOf(f.opens, 1, phase)
    }
  })

  test('finishes on the store it started with when a request replaces it', async ({
    assert,
    cleanup,
  }) => {
    const f = await bootExpiredMode(cleanup)
    const deleting = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { pruneEvents, read } = f.store
    f.store.pruneEvents = async (input) => {
      deleting.resolve()
      await resume.promise
      return Reflect.apply(pruneEvents, f.store, [input])
    }
    const pass = f.runtime.prune()
    await deleting.promise
    // One request fails, and the next one opens an empty replacement.
    f.store.read = async () => {
      throw new Error('connection closed')
    }
    await assert.rejects(() => f.runtime.activeMode(f.owner), 'Masquerade is unavailable')
    f.store.read = read
    f.source.store = new MemoryControlStore()
    assert.isFalse(await f.runtime.activeMode(f.owner))
    assert.lengthOf(f.opens, 2)
    resume.resolve()
    assert.deepInclude(await pass, { expired: 1, eventsDeleted: 1 })
    assert.lengthOf(f.opens, 2)
  })

  test('refuses an invalid batch size before touching the store', async ({ assert, cleanup }) => {
    const f = await bootExpiredMode(cleanup)
    let calls = 0
    for (const operation of ['pruneEvents', 'expiredBatch'] as const) {
      f.store[operation] = async () => {
        calls++
        throw new Error('the store was used')
      }
    }
    await assert.rejects(
      () => f.runtime.prune({ batchSize: 0 }),
      InvalidArgumentsException,
      'Masquerade prune batch size must be an integer from 1 to 1000'
    )
    assert.equal(calls, 0)
  })
})
