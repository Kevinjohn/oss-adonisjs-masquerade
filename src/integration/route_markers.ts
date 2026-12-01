import type { HttpContext } from '@adonisjs/core/http'

const marker = Symbol('masquerade.routeMarker')
/** The name the application registers `MasqueradeRouteMarkerMiddleware` under in `start/kernel.ts`. */
export const routeMarkerMiddlewareName = 'masquerade'
type MarkerName = 'sensitive' | 'allowMutation'
type RouteMetadata = { middleware: { all(): Iterable<unknown> } }
/** @internal */
type MarkedMiddleware = ((ctx: HttpContext, next: () => Promise<unknown>) => Promise<unknown>) & {
  [marker]?: MarkerName
}

/**
 * Mark a route or route group as always blocked while a masquerade is active.
 *
 * @example
 * ```ts
 * import { sensitive } from '@kevinjohn/adonisjs-masquerade/http'
 * import router from '@adonisjs/core/services/router'
 * import type { HttpContext } from '@adonisjs/core/http'
 *
 * export function mountBilling(updateBilling: (ctx: HttpContext) => Promise<void>) {
 *   router.post('/billing', updateBilling).use(sensitive())
 * }
 * ```
 */
export function sensitive(): MarkedMiddleware {
  return createMarker('sensitive')
}

/**
 * Mark unsafe actions as allowed in edit mode, except on sensitive routes.
 *
 * @example
 * ```ts
 * import { allowMutation } from '@kevinjohn/adonisjs-masquerade/http'
 * import router from '@adonisjs/core/services/router'
 * import type { HttpContext } from '@adonisjs/core/http'
 *
 * export function mountPreferences(updatePreferences: (ctx: HttpContext) => Promise<void>) {
 *   router.patch('/preferences', updatePreferences).use(allowMutation())
 * }
 * ```
 */
export function allowMutation(): MarkedMiddleware {
  return createMarker('allowMutation')
}

function createMarker(name: MarkerName): MarkedMiddleware {
  const middleware: MarkedMiddleware = async (_ctx, next) => next()
  Object.defineProperty(middleware, marker, { value: name })
  return middleware
}

type RoutePolicy = 'default' | 'allow_mutation' | 'sensitive'

/** Read the policy of the matched route, including inherited group middleware. */
export function routeMarkers(ctx: { route?: RouteMetadata }): RoutePolicy {
  let policy: RoutePolicy = 'default'
  for (const middleware of ctx.route?.middleware.all() ?? []) {
    const name =
      typeof middleware === 'function'
        ? (middleware as MarkedMiddleware)[marker]
        : namedMarker(middleware)
    if (name === 'sensitive') return 'sensitive'
    if (name === 'allowMutation') policy = 'allow_mutation'
  }
  return policy
}

/** Named middleware checks its own registration, independent of the route's resolved policy. */
export function hasNamedRouteMarker(ctx: { route?: RouteMetadata }, name: MarkerName): boolean {
  if (name !== 'sensitive' && name !== 'allowMutation') return false
  return [...(ctx.route?.middleware.all() ?? [])].some((entry) => namedMarker(entry) === name)
}

function namedMarker(middleware: unknown): MarkerName | undefined {
  if (typeof middleware !== 'object' || middleware === null) return undefined
  const named = middleware as { name?: unknown; args?: unknown }
  if (named.name !== routeMarkerMiddlewareName) return undefined
  const options = Array.isArray(named.args) ? named.args[0] : named.args
  const value = (options as { marker?: unknown } | undefined)?.marker
  return value === 'sensitive' || value === 'allowMutation' ? value : undefined
}
