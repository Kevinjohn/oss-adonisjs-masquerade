import type { ApplicationService } from '@adonisjs/core/types'

class AccountKitBlockerStatus {
  #verified = new WeakSet<ApplicationService>()
  #providers = new WeakSet<ApplicationService>()

  /** Set when the Masquerade Account Kit provider is registered. */
  recordAccountKitProvider(app: ApplicationService): void {
    this.#providers.add(app)
  }

  hasAccountKitProvider(app: ApplicationService): boolean {
    return this.#providers.has(app)
  }

  /** Set only after the committed router and installed blocker have been checked. */
  recordAccountKitBlocker(app: ApplicationService): void {
    this.#verified.add(app)
  }

  hasVerifiedAccountKitBlocker(app: ApplicationService): boolean {
    return this.#verified.has(app)
  }
}

export const accountKitBlockerStatus = new AccountKitBlockerStatus()
