import { MasqueradeRequestException } from '../errors.ts'
import { E_MASQUERADE_ACTION_BLOCKED, E_MASQUERADE_CONTEXT_CHANGED } from '../errors.ts'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { errors } from '@adonisjs/auth'
import { requireContext } from '../context_token.ts'
import { resolveRuntime } from '../integration/runtime.ts'
import { contextEnforcement } from '../integration/context_enforcement.ts'
import {
  CONTEXT_HEADER,
  isSafeMethod,
  needsContextToken,
  readContextToken,
} from './context_protocol.ts'
import { hasAuthMiddleware, routeGuards } from '../integration/route_guards.ts'
import { routeMarkers } from '../integration/route_markers.ts'
import { maybeInjectMasqueradeBar } from './bar/inject.ts'

/**
 * Register after initialize_auth and before silent_auth on the host router.
 *
 * The Auth named middleware must be registered under the literal key `auth`. Under another key,
 * effective routes fall back to the raw actor, `masquerade:routes --verify` reports
 * `"outside effective guard"`, and raw `masqueradeEdge.share` still shows the stored mode.
 *
 * @example
 * ```ts
 * import { MasqueradeContextMiddleware } from '@kevinjohn/adonisjs-masquerade/http'
 * import router from '@adonisjs/core/services/router'
 *
 * router.use([
 *   () => import('@adonisjs/auth/initialize_auth_middleware'),
 *   async () => ({ default: MasqueradeContextMiddleware }),
 * ])
 * ```
 */
export default class MasqueradeContextMiddleware {
  /**
   * Enforce context freshness and active-mode route requirements on effective-guard routes.
   *
   * @example
   * ```ts
   * return new MasqueradeContextMiddleware().handle(ctx, next)
   * ```
   */
  async handle(ctx: HttpContext, next: NextFn): Promise<void> {
    const guards = routeGuards(ctx.route, String(ctx.auth.defaultGuard))
    if (guards.length === 0 && !hasAuthMiddleware(ctx.route)) {
      await next()
      return
    }
    // Resolve the effective aliases before choosing the boundary, but ensure
    // every potentially business-authenticated response is non-cacheable.
    setNoStore(ctx)
    const runtime = await resolveRuntime(ctx)
    // A fallback raw/token guard could bypass admission or replace the effective facade user.
    // Session-only business routes must select effective guards exclusively.
    const selected = runtime.selectGuard(ctx)
    if (selected.kind !== 'effective') {
      await next()
      if (selected.kind === 'raw') {
        await maybeInjectMasqueradeBar(ctx, runtime, { kind: 'raw', rawGuard: selected.raw })
      }
      return
    }
    const admitted = await runtime.admit(ctx).catch((error: unknown) => {
      // Named auth owns native login redirects and unauthorized rendering. Its check will
      // observe this same cached rejection; no mode state has been read or handler admitted.
      if (error instanceof errors.E_UNAUTHORIZED_ACCESS) return null
      throw error
    })
    if (!admitted) {
      await next()
      return
    }
    const { context } = admitted
    const unsafe = !isSafeMethod(ctx.request.method())
    // A safe request needs no token, but one that declares a stale context is refused like a write.
    if (needsContextToken(ctx)) {
      const { token, conflict } = readContextToken(ctx)
      let contextError: MasqueradeRequestException | undefined
      try {
        if (conflict) throw new E_MASQUERADE_CONTEXT_CHANGED()
        requireContext(token, context.contextToken)
      } catch (error) {
        if (!(error instanceof MasqueradeRequestException)) throw error
        contextError = error
      }
      if (contextError) {
        if (runtime.config.contextEnforcement === 'enforce') throw contextError
        ctx.logger.warn({
          code: contextError.code,
          route: ctx.route?.name ?? ctx.route?.pattern,
          actorId: context.actorId,
        })
      }
    }
    if (context.isMasquerading) {
      const policy = routeMarkers(ctx)
      if (policy === 'sensitive') throw new E_MASQUERADE_ACTION_BLOCKED('sensitive')
      if (unsafe && context.access !== 'edit') throw new E_MASQUERADE_ACTION_BLOCKED('view_only')
      if (unsafe && policy !== 'allow_mutation')
        throw new E_MASQUERADE_ACTION_BLOCKED('mutation_not_allowed')
    }
    contextEnforcement.markContextEnforced(ctx)
    await next()
    await maybeInjectMasqueradeBar(ctx, runtime, { kind: 'effective', admitted })
  }
}

function setNoStore(ctx: HttpContext): void {
  ctx.response.header('Cache-Control', 'no-store')
  ctx.response.vary(['Accept', CONTEXT_HEADER])
}
