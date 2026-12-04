import type { MiddlewareFn, ParsedNamedMiddleware } from '@adonisjs/core/types/http'
import type { ModeAccess, SubjectId } from '../types.ts'

/**
 * Safe identity fields for a host business audit record; every key is always present. While
 * masquerading, `modeId` and `access` are set; otherwise both are `null`.
 */
export type MasqueradeAuditFields = Readonly<
  {
    actorId: SubjectId
    actorIncarnation: string
    effectiveId: SubjectId
    effectiveIncarnation: string
  } & (
    | { isMasquerading: false; modeId: null; access: null }
    | { isMasquerading: true; modeId: string; access: ModeAccess }
  )
>

/** Options for `MasqueradeRuntime.registerRoutes`. */
export interface MasqueradeRoutesOptions<Guard extends string> {
  /** The host's named auth middleware, usually `middleware.auth` from `#start/kernel`. */
  auth: (options: { guards: Guard[] }) => MiddlewareFn | ParsedNamedMiddleware
  /** The raw guard that authenticates the operator, such as `web` or `api`. */
  guard: Guard
  /** Limiter for `POST /start`. */
  startLimiter: MiddlewareFn | ParsedNamedMiddleware
  /** Limiter for `POST /stop`, with its own budget. */
  stopLimiter: MiddlewareFn | ParsedNamedMiddleware
  /** Defaults to `/masquerade`. */
  prefix?: string
  /** Route name prefix; defaults to `masquerade`, giving `masquerade.status|start|stop`. */
  as?: string
}

/** Options for the named `masquerade` route marker middleware. */
export interface RouteMarkerOptions {
  /** `sensitive` blocks the route during a masquerade; `allowMutation` permits unsafe methods in edit mode. */
  marker: 'sensitive' | 'allowMutation'
}
