import { defineConfig } from '../src/define_config.ts'
import { errors } from '../index.ts'
import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import { getCommand, getMetaData } from './helpers/commands.ts'
import { OPERATOR_STOP_OUTCOME } from '../src/stop_modes.ts'
import { fixture } from './helpers/core.ts'

async function ace(
  config: unknown,
  argv: string[],
  logger?: import('../src/types.ts').MasqueradeConfig<unknown, object>['logger'],
  answer?: boolean,
  output?: string[],
  nodeEnvironment = 'test',
  onError?: (error: unknown) => void,
  prepare?: (app: ApplicationService) => void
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
        providers: [() => import('@adonisjs/core/providers/app_provider')],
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
        prepare?.(app)
        if (onError) {
          const commands = await app.container.make('ace')
          commands.executed((command) => onError(command.error))
        }
        if (answer !== undefined) {
          const commands = await app.container.make('ace')
          commands.executing((command) => {
            const trap = command.prompt.trap('End every active masquerade mode?')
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
      'all',
      'force',
    ])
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
    await ace(f.config, ['masquerade:stop', '--all'], undefined, false)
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
    f.store.activeBatch = async () => {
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
    assert.notInclude(output.join('\n'), 'may also have committed')
    assert.notInclude(output.join('\n'), failure.message)
    assert.equal(reads, 2)
    assert.lengthOf(await activeBatch({ limit: 2 }), 1)
    assert.lengthOf(
      f.store.events.filter((event) => event.outcomeCode === OPERATOR_STOP_OUTCOME),
      1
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
})
