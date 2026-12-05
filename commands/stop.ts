import { debugLogger, reportObserverError } from '../src/debug.ts'
import {
  E_MASQUERADE_INVALID_INPUT,
  E_MASQUERADE_STOP_PROGRESS,
  E_MASQUERADE_UNAVAILABLE,
  E_MASQUERADE_UNKNOWN_ACTOR_ACCOUNT,
} from '../src/errors.ts'
import { formatErrorCause } from '../src/format_error_cause.ts'
import { isPersistedNamespaceV1 } from '../src/mode_limits.ts'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import { stopActiveModes } from '../src/stop_modes.ts'
import { resolveMasqueradeConfig } from '../src/define_config.ts'
import { SkippedModeReporter } from '../src/skipped_mode_reporter.ts'
import { runtimeStoreOpener } from '../src/integration/runtime_builder.ts'

/** End one operator's active mode, or every active mode, from the server. */
export default class StopCommand extends BaseCommand {
  static commandName = 'masquerade:stop'
  static description = "End an operator's active masquerade mode, or every active mode"
  static options = { startApp: true }

  @flags.string({ description: 'Operator account ID whose mode ends' })
  declare actor: string

  @flags.string({ description: 'Operator incarnation, for a deleted or reused account' })
  declare incarnation: string

  @flags.string({
    description: 'Authority namespace of the mode; defaults to the configured namespace',
  })
  declare namespace: string

  @flags.boolean({ description: 'End every active mode in every namespace' })
  declare all: boolean

  @flags.boolean({ description: 'Skip the confirmation for --all' })
  declare force: boolean

  async run(): Promise<void> {
    if ((this.actor === undefined) === (this.all !== true)) {
      this.logger.error('Pass exactly one of --actor <id> or --all.')
      this.exitCode = 1
      return
    }
    if (this.all && this.incarnation !== undefined) {
      this.logger.error('--incarnation applies only with --actor.')
      this.exitCode = 1
      return
    }
    if (this.all && this.namespace !== undefined) {
      this.logger.error('--namespace applies only with --actor.')
      this.exitCode = 1
      return
    }
    if (
      this.all &&
      this.force !== true &&
      !(await this.prompt.confirm('End every active mode in every namespace?'))
    ) {
      this.logger.info('Nothing stopped.')
      return
    }
    const configured = await resolveMasqueradeConfig<object>(this.app)
    // Without a configured authority, the runtime holds the native adapter's.
    let authority = configured.authority
    if (!authority) {
      const runtime = await this.app.container.make('masquerade.runtime')
      authority = runtime.config.authority
    }
    const config = { ...configured, authority }
    const namespace = this.namespace ?? config.authority.namespace
    if (!this.all) {
      if (!isPersistedNamespaceV1(namespace)) {
        this.logger.error(
          'Invalid --namespace: must be 1 to 128 UTF-8 bytes starting with an ASCII letter or digit and containing only ASCII letters, digits, ".", "_", ":", or "-".'
        )
        this.exitCode = 1
        return
      }
      if (namespace !== config.authority.namespace && this.incarnation === undefined) {
        this.logger.error(
          `--incarnation is required when --namespace (${namespace}) differs from the configured namespace (${config.authority.namespace}).`
        )
        this.exitCode = 1
        return
      }
    }

    const emitterService = await this.app.container.make('emitter')
    const emitter = emitterService as unknown as {
      emit(name: string, event: unknown): unknown
    }
    const skipped = new SkippedModeReporter(this.logger)
    const openStore = await runtimeStoreOpener(this.app)
    let result
    try {
      result = await stopActiveModes(
        config,
        {
          environment: this.app.nodeEnvironment,
          emitter: { emit: (name, event) => emitter.emit(name, event) },
          logger: config.logger ?? debugLogger,
          observerErrorHandler: reportObserverError,
          onSkipped: this.all ? skipped.report : undefined,
          openStore,
        },
        this.all
          ? { all: true }
          : { actorId: this.actor, actorIncarnation: this.incarnation, namespace }
      )
    } catch (error) {
      if (error instanceof E_MASQUERADE_INVALID_INPUT) {
        this.logger.error(
          error instanceof E_MASQUERADE_UNKNOWN_ACTOR_ACCOUNT
            ? 'Unknown operator account; pass --incarnation with the value from masquerade:status.'
            : 'Invalid --actor or --incarnation: an actor id has at most 255 bytes and an incarnation at most 128.'
        )
        this.exitCode = 1
        return
      }
      throw error
    }
    if (!this.all && result.stopped === 0 && result.expired === 0) {
      this.logger.info(
        `No active mode for actor ${this.actor} in namespace ${namespace}; IDs must match masquerade:status exactly.`
      )
      return
    }
    const completed =
      `Stopped ${result.stopped} mode(s)` +
      (result.expired ? ` and cleared ${result.expired} expired mode(s)` : '')
    if (result.drained !== false) {
      this.logger.info(`${completed}.`)
      return
    }
    const reason = result.reason === 'batch_limit' ? 'reached the batch limit' : 'made no progress'
    this.logger.info(
      `${completed}; the scan ${reason}. Run masquerade:stop --all again to retry remaining modes.`
    )
  }

  completed(): boolean {
    if (this.error instanceof E_MASQUERADE_STOP_PROGRESS) {
      const { message } = this.error
      this.logger.error(this.all ? `Bulk stop${message.slice('Stop'.length)}` : message)
      const cause = formatErrorCause(this.error.cause)
      if (cause) this.logger.error(`Cause: ${cause}`)
      return true
    }
    if (this.error instanceof E_MASQUERADE_UNAVAILABLE && this.error.cause !== undefined) {
      this.logger.error(this.error.message)
      const cause = formatErrorCause(this.error.cause)
      if (cause) this.logger.error(`Cause: ${cause}`)
      return true
    }
    return false
  }
}
