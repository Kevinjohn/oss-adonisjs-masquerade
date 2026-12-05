import { errors as authErrors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import type { ModeView } from '../types.ts'
import { resolveRuntime } from '../integration/runtime.ts'
import { CONTEXT_FIELD, CONTEXT_HEADER } from './context_protocol.ts'

/** Shares request-local masquerade state with Edge. */
class MasqueradeEdge {
  /**
   * Share the safe status projection and a token-only hidden-field renderer with Edge. An effective
   * route shares its memoized admission; any other route shares read-only status, so it never
   * admits, invalidates or applies `canUseRequest` for a request that runs as the actor.
   *
   * @example
   * ```ts
   * await masqueradeEdge.share(ctx)
   * return next()
   * ```
   */
  async share(ctx: HttpContext): Promise<ModeView> {
    const runtime = await resolveRuntime(ctx)
    if (runtime.selectGuard(ctx).kind === 'effective') {
      const { view } = await runtime.admit(ctx)
      return this.#shareMode(ctx, view)
    }
    const mode = await runtime.service.status(ctx)
    // Raw status retains the persisted token until a control or admission clears the mode.
    return this.#shareMode(
      ctx,
      mode.isMasquerading && Date.parse(mode.expiresAt) <= Date.now()
        ? { isMasquerading: false, contextToken: mode.contextToken }
        : mode
    )
  }

  /**
   * Share only authenticated effective-route status. Use in global presentation middleware
   * after the context middleware, where native auth still owns unauthenticated responses.
   *
   * @example
   * ```ts
   * await masqueradeEdge.shareEffective(ctx)
   * return next()
   * ```
   */
  async shareEffective(ctx: HttpContext): Promise<ModeView | undefined> {
    const runtime = await resolveRuntime(ctx)
    if (runtime.selectGuard(ctx).kind !== 'effective') return
    const admitted = await runtime.admit(ctx).catch((error: unknown) => {
      if (error instanceof authErrors.E_UNAUTHORIZED_ACCESS) return undefined
      throw error
    })
    if (admitted) return this.#shareMode(ctx, admitted.view)
  }

  #shareMode(ctx: HttpContext, mode: ModeView): ModeView {
    ctx.response.header('Cache-Control', 'private, no-store')
    ctx.response.vary(['Accept', CONTEXT_HEADER])
    const edge = ctx as HttpContext & {
      view?: { share(values: Record<string, unknown>): unknown }
    }
    edge.view?.share({ masquerade: mode, masqueradeContextField: () => contextField(mode) })
    return mode
  }
}

/**
 * Share the safe status projection and a token-only hidden-field renderer with Edge. An effective
 * route shares its memoized admission; any other route shares read-only status, so it never
 * admits, invalidates or applies `canUseRequest` for a request that runs as the actor.
 *
 * @example
 * ```ts
 * import { masqueradeEdge } from '@kevinjohn/adonisjs-masquerade/http'
 * import type { HttpContext } from '@adonisjs/core/http'
 * import type { NextFn } from '@adonisjs/core/types/http'
 *
 * export default class ShareSupportStateMiddleware {
 *   async handle(ctx: HttpContext, next: NextFn) {
 *     await masqueradeEdge.share(ctx)
 *     return next()
 *   }
 * }
 * ```
 */
export const masqueradeEdge = new MasqueradeEdge()

/**
 * Render with Edge's raw-output syntax; the token alphabet is strictly validated.
 *
 * @example
 * ```ts
 * import { contextField, masqueradeEdge } from '@kevinjohn/adonisjs-masquerade/http'
 * import type { HttpContext } from '@adonisjs/core/http'
 *
 * export async function supportContextInput(ctx: HttpContext) {
 *   return contextField(await masqueradeEdge.share(ctx))
 * }
 * ```
 */
export function contextField(mode: ModeView): string {
  return `<input type="hidden" name="${CONTEXT_FIELD}" value="${escapeAttribute(mode.contextToken)}">`
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"'<>]/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;'
      case '"':
        return '&quot;'
      case "'":
        return '&#39;'
      case '<':
        return '&lt;'
      default:
        return '&gt;'
    }
  })
}
