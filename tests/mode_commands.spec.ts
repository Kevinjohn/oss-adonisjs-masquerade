import { defineConfig } from '../src/define_config.ts'
import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import { getCommand, getMetaData } from './helpers/commands.ts'
import { OPERATOR_STOP_OUTCOME } from '../src/stop_modes.ts'
import { fixture } from './helpers/core.ts'
import { sqlFixture, transition } from './helpers/sql_store.ts'
import { buildModeRecord } from '../src/stores/lucid_row.ts'
import AccountKitProvider from '../providers/account_kit_provider.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { bindBootedRuntime } from './helpers/booted_runtime.ts'

async function ace(
  config: unknown,
  argv: string[],
  logger?: import('../src/types.ts').MasqueradeConfig<unknown, object>['logger'],
  answer?: boolean,
  output?: string[],
  nodeEnvironment = 'test',
  onError?: (error: unknown) => void,
  prepare?: (app: ApplicationService) => void | Promise<void>,
  providers: Array<() => Promise<{ default: unknown }>> = []
) {
  const previousNodeEnvironment = process.env.NODE_ENV
  const previousExitCode = process.exitCode
  process.env.NODE_ENV = nodeEnvironment
  process.exitCode = 0
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      config: {
        masquerade:
          config === undefined
            ? undefined
            : defineConfig({ ...(config as ReturnType<typeof fixture>['config']), logger }),
      },
      rcFileContents: {
        commands: [() => import('./helpers/commands.js')],
        providers: [() => import('@adonisjs/core/providers/app_provider'), ...providers],
      },
    })
    .create(new URL('../', import.meta.url))
  const kernel = ignitor.ace()
  let exitCode: number | undefined
  // Ace prints a command's error itself; keep it when the test asks for the output.
  const print = { log: console.log, error: console.error }
  if (output) {
    console.log = (...args: unknown[]) => output.push(args.map(String).join(' '))
    console.error = console.log
  }
  try {
    await kernel
      .configure(async (app) => {
        await app.boot()
        await prepare?.(app)
        if (onError) {
          const commands = await app.container.make('ace')
          commands.executed((command) => onError(command.error))
        }
        if (answer !== undefined) {
          const commands = await app.container.make('ace')
          commands.executing((command) => {
            const trap = command.prompt.trap('End every active mode in every namespace?')
            if (answer) trap.accept()
            else trap.reject()
          })
        }
      })
      .handle(argv)
    exitCode = process.exitCode as number | undefined
  } finally {
    console.log = print.log
    console.error = print.error
    if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnvironment
    process.exitCode = previousExitCode
  }
  process.exitCode = 0
  return exitCode
}

test.group('masquerade:status and masquerade:stop Ace commands', () => {
  test('are discoverable through the package command loader', async ({ assert }) => {
    const metadata = await getMetaData()
    const status = metadata.find((command) => command.commandName === 'masquerade:status')
    const stop = metadata.find((command) => command.commandName === 'masquerade:stop')
    assert.equal(status?.flags.find((flag) => flag.flagName === 'limit')?.type, 'number')
    assert.sameMembers(stop?.flags.map((flag) => flag.flagName) ?? [], [
      'actor',
      'incarnation',
      'namespace',
      'all',
      'force',
    ])
    assert.include(
      stop?.flags.find((flag) => flag.flagName === 'all')?.description ?? '',
      'every namespace'
    )
    const { default: StatusCommand } = await import('../commands/status.js')
    const { default: StopCommand } = await import('../commands/stop.js')
    assert.equal(await getCommand(status!), StatusCommand)
    assert.equal(await getCommand(stop!), StopCommand)
  })

  test('status lists and stop ends a mode through Ace', async ({ assert }) => {
    const f = fixture()
    // The command reads the real clock, so the mode must still be live now.
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    assert.notEqual(await ace(f.config, ['masquerade:status']), 1)
    const loggerCalls: unknown[][] = []
    const logger = {
      info: (...args: unknown[]) => loggerCalls.push(args),
      error: (...args: unknown[]) => loggerCalls.push(args),
    }
    assert.notEqual(await ace(f.config, ['masquerade:stop', '--actor=a'], logger), 1)
    assert.lengthOf(loggerCalls, 1)
    assert.equal((loggerCalls[0][0] as { kind: string }).kind, 'invalidated')
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
    assert.equal(f.store.events.at(-1)?.outcomeCode, OPERATOR_STOP_OUTCOME)
  })

  test('stop reports a rejecting listener to the configured logger', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    await f.start(await f.create())
    const errorsLogged: unknown[] = []
    const logger = { info: () => {}, error: (event: unknown) => errorsLogged.push(event) }
    const exitCode = await ace(
      f.config,
      ['masquerade:stop', '--actor=a'],
      logger,
      undefined,
      undefined,
      'test',
      undefined,
      async (app) => {
        const emitter = await app.container.make('emitter')
        emitter.on('masquerade:invalidated' as never, async () => {
          throw new Error('private listener failure')
        })
      }
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.notEqual(exitCode, 1)
    assert.deepEqual(errorsLogged, [
      { category: 'observer', operation: 'deliver', code: 'E_MASQUERADE_UNAVAILABLE' },
    ])
  })

  for (const adapter of ['memory', 'lucid'] as const) {
    test(`status applies its limit after expiry filtering in the ${adapter} store`, async ({
      assert,
    }) => {
      const f = fixture()
      const sql = adapter === 'lucid' ? await sqlFixture() : undefined
      const store = sql?.store ?? f.store
      const config = { ...f.config, store: async () => store }
      try {
        const now = Date.now()
        for (const [actorId, start] of [
          ['lapsed-one', now - 3_600_000],
          ['lapsed-two', now - 1_800_000],
          ['newer-live', now - 1000],
          ['latest-live', now],
        ] as const) {
          const candidate = transition(1, actorId)
          candidate.next.startedAt =
            candidate.next.updatedAt =
            candidate.event.at =
              new Date(start).toISOString()
          candidate.next.expiresAt = new Date(start + 900_000).toISOString()
          const outcome = await store.compareAndSet(candidate)
          assert.equal(outcome.status, 'applied')
        }

        const output: string[] = []
        assert.equal(
          await ace(config, ['masquerade:status', '--limit=1'], undefined, undefined, output),
          0
        )
        assert.include(output.join('\n'), 'newer-live')
        assert.include(output.join('\n'), 'Showing the first 1 mode(s)')
        assert.notInclude(output.join('\n'), 'lapsed-one')
        assert.notInclude(output.join('\n'), 'latest-live')

        output.length = 0
        assert.equal(
          await ace(config, ['masquerade:stop', '--all', '--force'], undefined, undefined, output),
          0
        )
        assert.include(output.join('\n'), 'Stopped 2 mode(s) and cleared 2 expired mode(s).')
        assert.deepEqual(await store.activeBatch({ limit: 3 }), [])
      } finally {
        await sql?.cleanup()
      }
    })
  }

  test('status and bulk stop report skipped Lucid rows and reach healthy rows', async ({
    assert,
  }) => {
    const f = fixture()
    const sql = await sqlFixture()
    try {
      const now = Date.now()
      const earlier = new Date(now - 1000).toISOString()
      const expiry = new Date(now + 899_000).toISOString()
      const corrupt = transition(1, 'malformed')
      corrupt.next.startedAt = corrupt.next.updatedAt = earlier
      corrupt.next.expiresAt = expiry
      const records = Array.from({ length: 101 }, (_, index) => ({
        ...buildModeRecord(corrupt.next, null),
        actor_id: `malformed-${String(index).padStart(3, '0')}`,
        revision_nonce: 'malformed',
      }))
      for (let index = 0; index < records.length; index += 25)
        await sql.client
          .knexQuery()
          .table('masquerade_modes')
          .insert(records.slice(index, index + 25))
      await sql.client
        .knexQuery()
        .table('masquerade_modes')
        .insert({
          ...buildModeRecord(corrupt.next, null),
          actor_id: 'exhausted-row',
          revision: Number.MAX_SAFE_INTEGER,
        })
      const live = transition(1, 'healthy-row')
      live.next.startedAt = live.next.updatedAt = live.event.at = new Date(now).toISOString()
      live.next.expiresAt = new Date(now + 900_000).toISOString()
      const outcome = await sql.store.compareAndSet(live)
      assert.equal(outcome.status, 'applied')
      const config = { ...f.config, store: async () => sql.store }
      const output: string[] = []

      assert.equal(
        await ace(config, ['masquerade:status', '--limit=1'], undefined, undefined, output),
        0
      )
      assert.include(output.join('\n'), 'healthy-row')
      for (const actorId of ['malformed-000', 'malformed-100', 'exhausted-row'])
        assert.include(output.join('\n'), actorId)
      assert.include(output.join('\n'), 'Showing the first 1 mode(s)')

      output.length = 0
      assert.equal(
        await ace(config, ['masquerade:stop', '--all', '--force'], undefined, undefined, output),
        0
      )
      assert.include(output.join('\n'), 'Stopped 1 mode(s).')
      for (const actorId of ['malformed-000', 'malformed-100', 'exhausted-row']) {
        assert.lengthOf(
          output.filter((line) => line.includes(actorId)),
          1
        )
        const skipped = await sql.client.from('masquerade_modes').where('actor_id', actorId).first()
        assert.equal(skipped?.state, 'active')
      }
      const cleared = await sql.store.read(live.owner)
      assert.equal(cleared?.state, 'idle')
    } finally {
      await sql.cleanup()
    }
  })

  test('operator warnings distinguish SQLite text and blob keys with the same bytes', async ({
    assert,
  }) => {
    const f = fixture()
    const sql = await sqlFixture()
    try {
      const now = Date.now()
      const corrupt = transition(1, 'alice')
      corrupt.next.startedAt = corrupt.next.updatedAt = new Date(now - 1000).toISOString()
      corrupt.next.expiresAt = new Date(now + 899_000).toISOString()
      const text = buildModeRecord({ ...corrupt.next, revisionNonce: 'malformed' }, null)
      await sql.client
        .knexQuery()
        .table('masquerade_modes')
        .insert([text, { ...text, actor_id: Buffer.from('alice') }])

      const live = transition(1, 'healthy')
      live.next.startedAt = live.next.updatedAt = live.event.at = new Date(now).toISOString()
      live.next.expiresAt = new Date(now + 900_000).toISOString()
      const outcome = await sql.store.compareAndSet(live)
      assert.equal(outcome.status, 'applied')
      const config = { ...f.config, store: async () => sql.store }
      for (const [argv, success] of [
        [['masquerade:status', '--limit=1'], 'healthy'],
        [['masquerade:stop', '--all', '--force'], 'Stopped 1 mode(s).'],
      ] as const) {
        const output: string[] = []
        assert.equal(await ace(config, [...argv], undefined, undefined, output), 0)
        assert.include(output.join('\n'), success)
        const warnings = output.filter((line) => line.includes('Skipped active mode'))
        assert.lengthOf(warnings, 2)
        assert.include(warnings.join('\n'), '["sql","alice","original"]')
        assert.include(warnings.join('\n'), '["sql",{"blobHex":"616c696365"},"original"]')
      }
    } finally {
      await sql.cleanup()
    }
  }).skip(process.env.DB_CLIENT === 'pg', 'requires SQLite storage classes in a text column')

  test('stop uses the runtime authority when the config leaves it to the native adapter', async ({
    assert,
  }) => {
    const f = fixture()
    f.state.now = Date.now()
    await f.start(await f.create())
    const { authority, ...config } = f.config
    const exitCode = await ace(
      config,
      ['masquerade:stop', '--actor=a'],
      undefined,
      undefined,
      undefined,
      'test',
      undefined,
      (app) => app.container.bindValue('masquerade.runtime', { config: { authority } } as never)
    )
    assert.notEqual(exitCode, 1)
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'idle')
  })

  test('status and stop reuse the store the runtime opened', async ({ assert }) => {
    for (const argv of [['masquerade:status'], ['masquerade:stop', '--actor=a']]) {
      const f = fixture()
      f.state.now = Date.now()
      await f.start(await f.create())
      let opens = 0
      const config = {
        ...f.config,
        store: async () => {
          opens++
          return f.store
        },
      }
      const exitCode = await ace(
        config,
        argv,
        undefined,
        undefined,
        undefined,
        'test',
        undefined,
        (app) => bindBootedRuntime(app, config)
      )
      assert.notEqual(exitCode, 1)
      assert.equal(opens, 1, argv[0])
      const row = await f.store.read(f.owner)
      assert.equal(row?.state, argv[0] === 'masquerade:stop' ? 'idle' : 'active')
    }
  })

  test('status and stop report the store setup error, not an outage', async ({ assert }) => {
    for (const argv of [['masquerade:status'], ['masquerade:stop', '--actor=a']]) {
      const f = fixture()
      const setup = new errors.E_MASQUERADE_INVALID_CONFIGURATION('store')
      const config = {
        ...f.config,
        store: async () => {
          throw setup
        },
      }
      let error: unknown
      const exitCode = await ace(config, argv, undefined, undefined, [], 'test', (caught) => {
        error = caught
      })
      assert.equal(exitCode, 1, argv[0])
      assert.strictEqual(error, setup, argv[0])

      const missing = fixture()
      Object.defineProperty(missing.store, 'activeBatch', { value: undefined })
      error = undefined
      await ace(missing.config, argv, undefined, undefined, [], 'test', (caught) => {
        error = caught
      })
      assert.instanceOf(error, errors.E_MASQUERADE_INVALID_STORE, argv[0])
      assert.equal((error as { field?: string }).field, 'store.activeBatch', argv[0])
    }
  })

  test('operator commands accept the test-only store only in the Node test environment', async ({
    assert,
  }) => {
    for (const command of ['status', 'stop --all --force', 'prune']) {
      const f = fixture()
      f.state.now = Date.now()
      const service = await f.create()
      await f.start(service)
      const argv = [
        'masquerade:' + command.replace(' --all --force', ''),
        ...command.split(' ').slice(1),
      ]
      assert.notEqual(await ace(f.config, argv), 1)

      const production = fixture()
      production.state.now = Date.now()
      const productionService = await production.create()
      await production.start(productionService)
      let storeFactories = 0
      production.config.store = async () => {
        storeFactories++
        return production.store
      }
      const requiredOperation = command === 'prune' ? 'expiredBatch' : 'activeBatch'
      let operationCalls = 0
      if (requiredOperation === 'activeBatch') {
        const originalOperation = production.store.activeBatch.bind(production.store)
        production.store.activeBatch = async (input) => {
          operationCalls++
          return originalOperation(input)
        }
      } else {
        const originalOperation = production.store.expiredBatch.bind(production.store)
        production.store.expiredBatch = async (input) => {
          operationCalls++
          return originalOperation(input)
        }
      }
      const output: string[] = []
      assert.equal(
        await ace(production.config, argv, undefined, undefined, output, 'production'),
        1
      )
      assert.equal(storeFactories, 1)
      assert.equal(operationCalls, 0)
      const remaining = await production.store.read(production.owner)
      assert.equal(remaining?.state, 'active')
    }
  })

  test('out-of-range --limit and --batch-size are input errors, not outages', async ({
    assert,
  }) => {
    const f = fixture()
    for (const [argv, flag] of [
      [['masquerade:status', '--limit=0'], '--limit'],
      [['masquerade:prune', '--batch-size=1001'], '--batch-size'],
    ] as const) {
      const output: string[] = []
      assert.equal(await ace(f.config, [...argv], undefined, undefined, output), 1)
      const printed = output.join('\n')
      assert.include(
        printed,
        `InvalidArgumentsException: ${flag} must be an integer from 1 to 1000`
      )
      assert.notInclude(printed, 'unavailable')
    }
  })

  test('stop --all asks first and stops nothing when the answer is no', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    let promptMessage: string | undefined
    await ace(
      f.config,
      ['masquerade:stop', '--all'],
      undefined,
      undefined,
      undefined,
      'test',
      undefined,
      async (app) => {
        const commands = await app.container.make('ace')
        commands.executing((command) => {
          const confirm = command.prompt.confirm.bind(command.prompt)
          command.prompt.confirm = (async (message: string, ...rest: unknown[]) => {
            promptMessage = message
            return confirm(message, ...(rest as []))
          }) as typeof command.prompt.confirm
          command.prompt.trap('End every active mode in every namespace?').reject()
        })
      }
    )
    assert.equal(promptMessage, 'End every active mode in every namespace?')
    const declined = await f.store.read(f.owner)
    assert.equal(declined?.state, 'active')
    await ace(f.config, ['masquerade:stop', '--all'], undefined, true)
    const confirmed = await f.store.read(f.owner)
    assert.equal(confirmed?.state, 'idle')
    assert.equal(f.store.events.at(-1)?.outcomeCode, OPERATOR_STOP_OUTCOME)
  })

  test('stop --all reports a conflict-limited scan without overstating the stopped count', async ({
    assert,
  }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    f.store.compareAndSet = async () => ({ status: 'conflict' })
    const output: string[] = []

    assert.notEqual(
      await ace(f.config, ['masquerade:stop', '--all', '--force'], undefined, undefined, output),
      1
    )
    const remaining = await f.store.read(f.owner)
    assert.equal(remaining?.state, 'active')
    assert.include(
      output.join('\n'),
      'Stopped 0 mode(s); the scan made no progress. Run masquerade:stop --all again to retry remaining modes.'
    )
  })

  test('stop --all reports a confirmed stop when the next batch read fails', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const activeBatch = f.store.activeBatch.bind(f.store)
    let reads = 0
    const failure = new Error('later batch read failed')
    f.store.activeBatch = async ({ onSkipped }) => {
      onSkipped?.({ namespace: 'test', actorId: 'damaged-row', actorIncarnation: 'original' })
      if (++reads === 2) throw failure
      return activeBatch({ limit: 1 })
    }
    const output: string[] = []

    let commandError: unknown
    assert.equal(
      await ace(
        f.config,
        ['masquerade:stop', '--all', '--force'],
        undefined,
        undefined,
        output,
        'test',
        (error) => {
          commandError = error
        }
      ),
      1
    )
    assert.instanceOf(commandError, errors.E_MASQUERADE_STOP_PROGRESS)
    assert.equal(
      (commandError as InstanceType<typeof errors.E_MASQUERADE_STOP_PROGRESS>).cause,
      failure
    )
    assert.include(
      output.join('\n'),
      'Bulk stop failed during active_batch: confirmed stopped 1 mode(s).'
    )
    const warnings = output.filter((line) => line.includes('damaged-row'))
    assert.lengthOf(warnings, 1)
    assert.include(warnings[0], 'Skipped active mode')
    assert.notInclude(output.join('\n'), 'may also have committed')
    assert.include(output.join('\n'), `Cause: Error: ${failure.message}`)
    assert.equal(reads, 2)
    assert.lengthOf(await activeBatch({ limit: 2 }), 1)
    assert.lengthOf(
      f.store.events.filter((event) => event.outcomeCode === OPERATOR_STOP_OUTCOME),
      1
    )
  })

  test('stop --all reports expired clears confirmed before a failed commit', async ({ assert }) => {
    const f = fixture()
    // Start both modes a day ago so the command's clock sees them lapsed.
    f.state.now = Date.now() - 24 * 60 * 60 * 1000
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    let commits = 0
    f.store.compareAndSet = async (input) => {
      if (++commits === 2) throw new Error('second commit failed')
      return compareAndSet(input)
    }
    const output: string[] = []

    assert.equal(
      await ace(f.config, ['masquerade:stop', '--all', '--force'], undefined, undefined, output),
      1
    )
    assert.include(
      output.join('\n'),
      'Bulk stop failed during stop_commit: confirmed stopped 0 mode(s) and cleared 1 expired mode(s).'
    )
  })

  test('stop --all reports an uncertain commit separately from confirmed stops', async ({
    assert,
  }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    f.store.compareAndSet = async (input) => {
      const result = await compareAndSet(input)
      if (input.owner.actorId === 'c' && result.status === 'applied') {
        return { status: 'indeterminate', transitionId: result.transitionId }
      }
      return result
    }
    const output: string[] = []

    assert.equal(
      await ace(f.config, ['masquerade:stop', '--all', '--force'], undefined, undefined, output),
      1
    )
    assert.include(
      output.join('\n'),
      'Bulk stop failed during stop_commit: confirmed stopped 1 mode(s). The failed transition may also have committed.'
    )
    assert.deepEqual(await f.store.activeBatch({ limit: 2 }), [])
    assert.lengthOf(
      f.store.events.filter((event) => event.outcomeCode === OPERATOR_STOP_OUTCOME),
      2
    )
  })

  test('stop --actor warns when its one transition may have committed', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    const compareAndSet = f.store.compareAndSet.bind(f.store)
    f.store.compareAndSet = async (input) => {
      await compareAndSet(input)
      return { status: 'indeterminate', transitionId: input.event.id }
    }
    const output: string[] = []
    const result = await ace(
      f.config,
      ['masquerade:stop', '--actor=a'],
      undefined,
      undefined,
      output
    )
    assert.equal(result, 1)
    assert.include(
      output.join('\n'),
      'Stop failed during stop_commit: confirmed stopped 0 mode(s). The failed transition may also have committed.'
    )
    assert.deepEqual(await f.store.activeBatch({ limit: 1 }), [])
    assert.lengthOf(f.store.events, 2)
  })

  test('stop --all --force ends every mode; bad flag combinations stop nothing', async ({
    assert,
  }) => {
    const f = fixture()
    // The command reads the real clock, so the modes must be live by it.
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    await f.start(service, { actorId: 'c' })
    assert.equal(await ace(f.config, ['masquerade:stop']), 1)
    assert.equal(await ace(f.config, ['masquerade:stop', '--actor=a', '--all']), 1)
    assert.equal(await ace(f.config, ['masquerade:stop', '--all', '--incarnation=a']), 1)
    assert.lengthOf(await f.store.activeBatch({ limit: 10 }), 2)
    assert.notEqual(await ace(f.config, ['masquerade:stop', '--all', '--force']), 1)
    assert.deepEqual(await f.store.activeBatch({ limit: 10 }), [])
    assert.deepEqual(
      f.store.events.slice(-2).map((event) => [event.kind, event.outcomeCode]),
      [
        ['invalidated', OPERATOR_STOP_OUTCOME],
        ['invalidated', OPERATOR_STOP_OUTCOME],
      ]
    )
  })

  test('stop --all runs when Account Kit route coverage is invalid', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    const service = await f.create()
    await f.start(service)
    const commandErrors: unknown[] = []
    const exitCode = await ace(
      f.config,
      ['masquerade:stop', '--all', '--force'],
      undefined,
      undefined,
      undefined,
      'test',
      (error) => commandErrors.push(error),
      async (app) => {
        app.container.bindValue(NativeAdapter, {
          managedGuard: { name: 'web', strategy: 'session' },
          kit: async () => ({ authentication: { assertGuard: () => {} } }),
        } as never)
        app.container.bindValue('account_kit.managed_routes', {
          registration: () => ({ routes: [{ name: 'auth.csrf', method: 'GET', path: '/csrf' }] }),
        } as never)
        // A managed route without the blocker.
        const router = await app.container.make('router')
        router.get('/csrf', async () => {}).as('accountKit.auth.csrf')
      },
      [async () => ({ default: AccountKitProvider })]
    )
    assert.deepEqual(commandErrors, [undefined])
    assert.notEqual(exitCode, 1)
    assert.deepEqual(await f.store.activeBatch({ limit: 10 }), [])
  })

  test('stop reports an unknown operator account without stopping anything', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    f.users.delete('a')
    const output: string[] = []
    assert.equal(
      await ace(f.config, ['masquerade:stop', '--actor=a'], undefined, undefined, output),
      1
    )
    assert.isTrue(
      output.some((line) =>
        line.includes(
          'Unknown operator account; pass --incarnation with the value from masquerade:status.'
        )
      )
    )
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'active')
  })

  test('stop reports an overlong identifier as invalid input, not an unknown account', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    await f.start(service)
    const inspections = f.state.inspectCount
    for (const argv of [
      [`--actor=${'a'.repeat(256)}`, '--incarnation=a'],
      [`--actor=${'a'.repeat(256)}`],
      ['--actor=a', `--incarnation=${'a'.repeat(129)}`],
    ]) {
      const output: string[] = []
      assert.equal(
        await ace(f.config, ['masquerade:stop', ...argv], undefined, undefined, output),
        1
      )
      assert.isTrue(output.some((line) => line.includes('Invalid --actor or --incarnation')))
      assert.isFalse(output.some((line) => line.includes('Unknown operator account')))
    }
    assert.equal(f.state.inspectCount, inspections)
    const row = await f.store.read(f.owner)
    assert.equal(row?.state, 'active')
  })

  test('stop --actor prints the cause when reading the control store fails', async ({ assert }) => {
    const f = fixture()
    f.state.now = Date.now()
    const failure = Object.assign(new Error('database connection dropped'), { code: 'ECONNRESET' })
    f.store.read = async () => {
      throw failure
    }
    const output: string[] = []
    let commandError: unknown
    const exitCode = await ace(
      f.config,
      ['masquerade:stop', '--actor=a'],
      undefined,
      undefined,
      output,
      'test',
      (error) => {
        commandError = error
      }
    )
    assert.equal(exitCode, 1)
    assert.instanceOf(commandError, errors.E_MASQUERADE_STORE_UNAVAILABLE)
    assert.equal((commandError as Error).cause, failure)
    assert.include(output.join('\n'), 'Cause: ECONNRESET: database connection dropped')
  })

  test('status prints the cause when listing active modes fails', async ({ assert }) => {
    const f = fixture()
    const failure = Object.assign(new Error('active batch query failed'), { code: 'ECONNREFUSED' })
    f.store.activeBatch = async () => {
      throw failure
    }
    const output: string[] = []
    let commandError: unknown
    const exitCode = await ace(
      f.config,
      ['masquerade:status'],
      undefined,
      undefined,
      output,
      'test',
      (error) => {
        commandError = error
      }
    )
    assert.equal(exitCode, 1)
    assert.instanceOf(commandError, errors.E_MASQUERADE_STORE_UNAVAILABLE)
    assert.equal((commandError as Error).cause, failure)
    assert.include(output.join('\n'), 'Cause: ECONNREFUSED: active batch query failed')
  })

  test('stop --actor prints the cause when inspecting the authority fails', async ({ assert }) => {
    const f = fixture()
    const failure = Object.assign(new Error('authority directory unreachable'), {
      code: 'ETIMEDOUT',
    })
    f.config.authority.inspectAccount = async () => {
      throw failure
    }
    const output: string[] = []
    let commandError: unknown
    const exitCode = await ace(
      f.config,
      ['masquerade:stop', '--actor=a'],
      undefined,
      undefined,
      output,
      'test',
      (error) => {
        commandError = error
      }
    )
    assert.equal(exitCode, 1)
    assert.instanceOf(commandError, errors.E_MASQUERADE_AUTHORITY_FAILED)
    assert.equal((commandError as Error).cause, failure)
    assert.include(output.join('\n'), 'Cause: ETIMEDOUT: authority directory unreachable')
  })

  test('stop --actor says when no mode matched a non-canonical id under incarnation id', async ({
    assert,
  }) => {
    const f = fixture()
    f.state.now = Date.now()
    const idConfig = {
      ...f.config,
      authority: {
        ...f.config.authority,
        incarnation: 'id' as const,
      },
    }
    const now = new Date(f.state.now).toISOString()
    const expiresAt = new Date(f.state.now + 900_000).toISOString()
    const active = transition(1, '42')
    active.owner.namespace = 'test'
    active.owner.actorIncarnation = '42'
    active.next.namespace = 'test'
    active.next.actorIncarnation = '42'
    active.next.startedAt = active.next.updatedAt = active.event.at = now
    active.next.expiresAt = expiresAt
    active.event.namespace = 'test'
    active.event.actorIncarnation = '42'
    const applied = await f.store.compareAndSet(active)
    assert.equal(applied.status, 'applied')

    const output: string[] = []
    const exitCode = await ace(
      idConfig,
      ['masquerade:stop', '--actor=042'],
      undefined,
      undefined,
      output
    )
    assert.equal(exitCode, 0)
    assert.include(
      output.join('\n'),
      'No active mode for actor 042 in namespace test; IDs must match masquerade:status exactly.'
    )
    const row = await f.store.read(active.owner)
    assert.equal(row?.state, 'active')
  })

  test('stop --namespace reaches modes in another namespace and requires --incarnation', async ({
    assert,
  }) => {
    const f = fixture()
    f.state.now = Date.now()

    const emptyStatus: string[] = []
    assert.equal(await ace(f.config, ['masquerade:status'], undefined, undefined, emptyStatus), 0)
    assert.include(emptyStatus.join('\n'), 'No active masquerade modes in any namespace.')

    const now = new Date(f.state.now).toISOString()
    const expiresAt = new Date(f.state.now + 900_000).toISOString()
    const other = transition(1, 'x')
    other.owner.namespace = 'b'
    other.owner.actorIncarnation = 'i'
    other.next.namespace = 'b'
    other.next.actorIncarnation = 'i'
    other.next.startedAt = other.next.updatedAt = other.event.at = now
    other.next.expiresAt = expiresAt
    other.event.namespace = 'b'
    other.event.actorIncarnation = 'i'
    const applied = await f.store.compareAndSet(other)
    assert.equal(applied.status, 'applied')

    const statusOutput: string[] = []
    assert.equal(await ace(f.config, ['masquerade:status'], undefined, undefined, statusOutput), 0)
    assert.include(
      statusOutput.join('\n'),
      'Active masquerade modes across all namespaces in the store:'
    )
    assert.include(statusOutput.join('\n'), 'b')
    assert.include(statusOutput.join('\n'), 'x')

    const missingIncarnation: string[] = []
    assert.equal(
      await ace(
        f.config,
        ['masquerade:stop', '--actor=x', '--namespace=b'],
        undefined,
        undefined,
        missingIncarnation
      ),
      1
    )
    assert.include(missingIncarnation.join('\n'), '--incarnation is required')
    const stillActive = await f.store.read(other.owner)
    assert.equal(stillActive?.state, 'active')

    const badNamespace: string[] = []
    assert.equal(
      await ace(
        f.config,
        ['masquerade:stop', '--actor=x', '--namespace=bad space', '--incarnation=i'],
        undefined,
        undefined,
        badNamespace
      ),
      1
    )
    assert.include(badNamespace.join('\n'), 'Invalid --namespace')

    const allWithNamespace: string[] = []
    assert.equal(
      await ace(
        f.config,
        ['masquerade:stop', '--all', '--force', '--namespace=b'],
        undefined,
        undefined,
        allWithNamespace
      ),
      1
    )
    assert.include(allWithNamespace.join('\n'), '--namespace applies only with --actor.')

    const stopOutput: string[] = []
    assert.equal(
      await ace(
        f.config,
        ['masquerade:stop', '--actor=x', '--namespace=b', '--incarnation=i'],
        undefined,
        undefined,
        stopOutput
      ),
      0
    )
    assert.include(stopOutput.join('\n'), 'Stopped 1 mode(s).')
    const stoppedRow = await f.store.read(other.owner)
    assert.equal(stoppedRow?.state, 'idle')
  })
})
