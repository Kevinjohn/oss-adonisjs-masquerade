/** The name the application registers `MasqueradeRouteMarkerMiddleware` under in `start/kernel.ts`. */
export const routeMarkerMiddlewareName = 'masquerade'
export type MarkerName = 'sensitive' | 'allowMutation'
type RouteMetadata = { middleware: { all(): Iterable<unknown> } }

type RoutePolicy = 'default' | 'allow_mutation' | 'sensitive'

/** Read the policy of the matched route, including inherited group middleware. */
export function routeMarkers(ctx: { route?: RouteMetadata }): RoutePolicy {
  let policy: RoutePolicy = 'default'
  for (const middleware of ctx.route?.middleware.all() ?? []) {
    const name = namedMarker(middleware)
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
