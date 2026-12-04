import { moduleCaller } from '@adonisjs/core/container'
import type { ParsedNamedMiddleware } from '@adonisjs/core/types/http'
import MasqueradeRouteMarkerMiddleware from '../http/route_marker_middleware.ts'
import { routeMarkerMiddlewareName, type MarkerName } from './route_markers.ts'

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
export function sensitive(): ParsedNamedMiddleware {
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
export function allowMutation(): ParsedNamedMiddleware {
  return createMarker('allowMutation')
}

/**
 * The reference the router builds for `middleware.masquerade({ marker })`, so a marker works
 * whether or not the application registered the named middleware.
 */
function createMarker(marker: MarkerName): ParsedNamedMiddleware {
  return {
    ...moduleCaller(MasqueradeRouteMarkerMiddleware, 'handle').toHandleMethod(),
    name: routeMarkerMiddlewareName,
    reference: MasqueradeRouteMarkerMiddleware,
    args: { marker },
  }
}
