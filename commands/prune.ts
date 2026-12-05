import { debugLogger, reportObserverError } from '../src/debug.ts'
import { E_MASQUERADE_PRUNE_PROGRESS, E_MASQUERADE_UNAVAILABLE } from '../src/errors.ts'
import { formatErrorCause } from '../src/format_error_cause.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import { pruneMasquerade, DEFAULT_PRUNE_BATCH_SIZE, MAX_PRUNE_BATCH_SIZE } from '../src/prune.ts'
import { resolveMasqueradeConfig } from '../src/define_config.ts'
import { runtimeStoreOpener } from '../src/integration/runtime_builder.ts'

/** Expire outdated modes and apply the configured audit-event retention permissions. */
export default class PruneCommand extends BaseCommand {
  static commandName = 'masquerade:prune'
  static description = 'Expire outdated masquerade modes and prune retained events'
  static options = { startApp: true }

  @flags.number({
    description: 'Maximum rows or events per batch; retention runs up to 100 batches per pass',
  })
  declare batchSize: number

  async run(): Promise<void> {
    const batchSize = this.batchSize ?? DEFAULT_PRUNE_BATCH_SIZE
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_PRUNE_BATCH_SIZE)
      throw new InvalidArgumentsException(
        `--batch-size must be an integer from 1 to ${MAX_PRUNE_BATCH_SIZE}`
      )
    const config = await resolveMasqueradeConfig<object>(this.app)

    const emitterService = await this.app.container.make('emitter')
    const emitter = emitterService as unknown as {
      emit(name: string, event: unknown): unknown
    }
    const result = await pruneMasquerade(
      config,
      {
        environment: this.app.nodeEnvironment,
        emitter: { emit: (name, event) => emitter.emit(name, event) },
        logger: config.logger ?? debugLogger,
        observerErrorHandler: reportObserverError,
        openStore: await runtimeStoreOpener(this.app),
      },
      { batchSize }
    )
    this.logger.info(`Expired ${result.expired} mode(s); deleted ${result.eventsDeleted} event(s).`)
    if (!result.retentionDrained)
      this.logger.warning('Expired audit events remain. Run masquerade:prune again.')
  }

  completed(): boolean {
    if (this.error instanceof E_MASQUERADE_PRUNE_PROGRESS) {
      this.logger.error(this.error.message)
      const cause = formatErrorCause(this.error.cause)
      if (cause) this.logger.error(`Cause: ${cause}`)
      if (this.error.skippedPhase)
        this.logger.warning(`Earlier row(s) were also skipped during ${this.error.skippedPhase}.`)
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
