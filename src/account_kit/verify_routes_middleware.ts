import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { E_MASQUERADE_ACCOUNT_KIT_ROUTES } from '../errors.ts'

/** Server middleware installed by the Account Kit provider when the router commits after ready. */
export default class VerifyAccountKitRoutesMiddleware {
  #verify: () => Promise<void>

  constructor(verify: () => Promise<void>) {
    this.#verify = verify
  }

  /** Verify committed managed routes before dispatching the request. */
  async handle(ctx: HttpContext, next: NextFn) {
    try {
      await this.#verify()
    } catch {
      ctx.logger.error(
        { code: 'E_MASQUERADE_UNAVAILABLE', component: 'account_kit' },
        'Account Kit managed routes could not be verified'
      )
      throw new E_MASQUERADE_ACCOUNT_KIT_ROUTES()
    }
    return next()
  }
}
