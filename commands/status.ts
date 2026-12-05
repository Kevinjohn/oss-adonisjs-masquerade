import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import {
  DEFAULT_ACTIVE_MODE_LIMIT,
  MAX_ACTIVE_MODE_LIMIT,
  listActiveModes,
} from '../src/active_modes.ts'
import { resolveMasqueradeConfig } from '../src/define_config.ts'
import { E_MASQUERADE_UNAVAILABLE } from '../src/errors.ts'
import { formatErrorCause } from '../src/format_error_cause.ts'
import { SkippedModeReporter } from '../src/skipped_mode_reporter.ts'
import { runtimeStoreOpener } from '../src/integration/runtime_builder.ts'

/** List active modes so an operator can see who is viewing which account. */
export default class StatusCommand extends BaseCommand {
  static commandName = 'masquerade:status'
  static description = 'List active masquerade modes across every namespace in the store'
  static options = { startApp: true }

  @flags.number({ description: 'Maximum modes to list' })
  declare limit: number

  async run(): Promise<void> {
    const limit = this.limit ?? DEFAULT_ACTIVE_MODE_LIMIT
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ACTIVE_MODE_LIMIT)
      throw new InvalidArgumentsException(
        `--limit must be an integer from 1 to ${MAX_ACTIVE_MODE_LIMIT}`
      )
    const config = await resolveMasqueradeConfig<object>(this.app)
    const skipped = new SkippedModeReporter(this.logger)
    const modes = await listActiveModes(
      config,
      { environment: this.app.nodeEnvironment, openStore: await runtimeStoreOpener(this.app) },
      { limit, onSkipped: skipped.report }
    )
    if (modes.length === 0) {
      this.logger.info('No active masquerade modes in any namespace.')
      return
    }
    this.logger.info('Active masquerade modes across all namespaces in the store:')
    const table = this.ui.table()
    table.head(['Namespace', 'Actor', 'Incarnation', 'Target', 'Access', 'Expires'])
    for (const mode of modes)
      table.row([
        mode.namespace,
        mode.actorId,
        mode.actorIncarnation,
        mode.targetId,
        mode.access,
        mode.expiresAt,
      ])
    table.render()
    if (modes.length === limit)
      this.logger.info(`Showing the first ${limit} mode(s); pass --limit to see more.`)
  }

  completed(): boolean {
    if (this.error instanceof E_MASQUERADE_UNAVAILABLE && this.error.cause !== undefined) {
      this.logger.error(this.error.message)
      const cause = formatErrorCause(this.error.cause)
      if (cause) this.logger.error(`Cause: ${cause}`)
      return true
    }
    return false
  }
}
