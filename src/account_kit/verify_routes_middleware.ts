import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { E_MASQUERADE_ACCOUNT_KIT_ROUTES } from '../errors.ts'

/** Server middleware installed by the Account Kit provider when the router commits after ready. */
export default class VerifyAccountKitRoutesMiddleware {
  #verify: () => Promise<{ reason: 'registration' | 'blocker_missing' } | void>

  /**
   * @param verify Resolves with the failure reason when the routes are wrong; a rejection is
   * logged as `unexpected`.
   */
  constructor(verify: () => Promise<{ reason: 'registration' | 'blocker_missing' } | void>) {
    this.#verify = verify
  }

  /**
   * Verify committed managed routes before dispatching the request. A failure logs a bounded
   * `reason` (`registration`, `blocker_missing` or `unexpected`), never the error text.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    let reason: 'registration' | 'blocker_missing' | 'unexpected' | undefined
    try {
      const failure = await this.#verify()
      reason = failure?.reason
    } catch {
      reason = 'unexpected'
    }
    if (reason) {
      ctx.logger.error(
        { code: 'E_MASQUERADE_UNAVAILABLE', component: 'account_kit', reason },
        'Account Kit managed routes could not be verified'
      )
      throw new E_MASQUERADE_ACCOUNT_KIT_ROUTES()
    }
    return next()
  }
}
