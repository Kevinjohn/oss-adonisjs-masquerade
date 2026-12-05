import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { Router } from '@adonisjs/core/http'
import { resolveMasqueradeConfig } from '../src/define_config.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'
import { verifyManagedRoutes } from '../src/account_kit/managed_route_verification.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { deriveGuardWiring } from '../src/integration/guard_wiring.ts'
import { analyzeRouteCoverage } from '../src/integration/route_coverage.ts'

/** Print a route coverage report from the router's committed route definitions. */
export default class RoutesCommand extends BaseCommand {
  static commandName = 'masquerade:routes'
  static description = 'Report masquerade route coverage and markers'
  static options = { startApp: true }

  @flags.boolean({ description: 'Fail when route coverage requires review' })
  declare verify: boolean

  @flags.array({ description: 'Accept a reviewed host route by exact domain, methods and pattern' })
  declare allowOutsideEffective?: string[]

  async run(): Promise<void> {
    if (this.allowOutsideEffective?.length && !this.verify) {
      this.logger.error('--allow-outside-effective requires --verify.')
      this.exitCode = 1
      return
    }
    const config = await resolveMasqueradeConfig<object>(this.app)
    const router = await this.app.container.make('router')
    const auth = await this.app.container.make('auth.manager')
    router.commit()
    const domains = router.toJSON()
    const accountKitProblem = accountKitBlockerStatus.hasAccountKitProvider(this.app)
      ? await this.#verifyAccountKitRoutes(router)
      : undefined
    const native =
      this.verify && this.app.container.hasBinding(NativeAdapter)
        ? await this.app.container.make(NativeAdapter)
        : undefined
    const wiring = deriveGuardWiring(auth.config.guards, native)
    // Without a configured authority, the runtime holds the native adapter's.
    let primaryRawGuard = config.authority?.guard ?? wiring.primaryRawGuard
    if (!primaryRawGuard) {
      const runtime = await this.app.container.make('masquerade.runtime')
      primaryRawGuard = runtime.config.authority.guard
    }
    const { sections, findings } = await analyzeRouteCoverage(
      domains,
      {
        defaultGuard: String(auth.defaultGuard),
        effectiveRawGuards: wiring.effectiveRawGuards,
        registeredRawGuards: wiring.registeredRawGuards,
        primaryRawGuard,
      },
      accountKitBlockerStatus.hasVerifiedAccountKitBlocker(this.app),
      {
        importController: (specifier) => this.app.import(specifier),
        verification: this.verify
          ? {
              exclusions: this.allowOutsideEffective ?? [],
              rawAdapterGuards: Object.keys(auth.config.guards).filter(
                (guard) => wiring.rawAdapters && Object.hasOwn(wiring.rawAdapters, guard)
              ),
            }
          : undefined,
      }
    )
    for (const section of sections) this.logger.info(section)
    if (accountKitProblem) findings.unshift(accountKitProblem)
    for (const finding of findings) this.logger.error(finding)
    if (findings.length) this.exitCode = 1
  }

  /** Run the Account Kit provider's route check here, so it blocks no other command. */
  async #verifyAccountKitRoutes(router: Router): Promise<string | undefined> {
    try {
      const failure = await verifyManagedRoutes(this.app, router)
      if (failure)
        return `Account Kit routes failed verification (${failure.reason}): ${failure.error.message}`
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return `Account Kit routes failed verification (unexpected): ${message}`
    }
  }
}
