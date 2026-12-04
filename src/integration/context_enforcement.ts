import { E_MASQUERADE_GUARD_WIRING } from '../errors.ts'
import type { HttpContext } from '@adonisjs/core/http'

class ContextEnforcement {
  #enforced = new WeakMap<HttpContext, HttpContext['route']>()

  /** Record that `masqueradeContext` applies its route permissions to this request. */
  markContextEnforced(ctx: HttpContext): void {
    this.#enforced.set(ctx, ctx.route)
  }

  /** Fail closed when admission requires context checks for the currently matched route. */
  assertContextEnforced(ctx: HttpContext, { isMasquerading }: { isMasquerading: boolean }): void {
    if (this.#enforced.has(ctx) && this.#enforced.get(ctx) === ctx.route) return
    if (!isMasquerading && !requiresFreshContext(ctx.request)) return
    ctx.logger?.error(
      { code: 'E_MASQUERADE_UNAVAILABLE', component: 'context_middleware' },
      'Masquerade context middleware did not run before effective authentication'
    )
    throw new E_MASQUERADE_GUARD_WIRING()
  }
}

export const contextEnforcement = new ContextEnforcement()

export function isUnsafeMethod(method: string): boolean {
  return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
}

function requiresFreshContext(request: HttpContext['request']): boolean {
  return isUnsafeMethod(request.method()) || request.header('X-Masquerade-Context') !== undefined
}
