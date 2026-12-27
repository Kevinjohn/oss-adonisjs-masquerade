import type { MiddlewareFn, ParsedNamedMiddleware } from '@adonisjs/core/types/http'
import type { ContextToken, Instant, ModeAccess, ModeView, Subject, SubjectId } from '../types.ts'

/** Active masquerade projection with target, access level and fixed expiry. */
export type ActiveModeView = Extract<ModeView, { isMasquerading: true }>

/** Screen edge where the default masquerade bar pins over the page. */
export type MasqueradeBarPosition = 'bottom' | 'top'

/** Which authenticated HTML responses receive the automatic masquerade bar. */
export type MasqueradeBarScope = 'authenticated' | 'effective'

/** Context passed to `bar.describeTarget` to format who the operator is masquerading as. */
export interface MasqueradeBarTargetContext<User, Request> {
  readonly targetId: SubjectId
  /** Available on effective routes where admission already inspected the target account. */
  readonly target?: Readonly<Subject<User>>
  /** Available on effective routes where admission already authenticated the actor. */
  readonly actor?: Readonly<Subject<User>>
  readonly mode: ActiveModeView
  readonly request: Request
}

/**
 * Data exposed to the default bar, custom HTML/CSS/JS templates and custom renderers.
 *
 * All values are raw, unescaped strings. Built-in `{{placeholder}}` interpolation HTML-escapes
 * them automatically; programmatic `bar.render` callbacks MUST HTML-escape untrusted fields
 * (such as `targetLabel`) before interpolating them into markup.
 */
export interface MasqueradeBarRenderData {
  readonly targetId: SubjectId
  readonly targetLabel: string
  readonly actorId?: SubjectId
  readonly access: ModeAccess
  readonly accessLabel: string
  readonly routeKind: 'effective' | 'raw'
  readonly startedAt: Instant
  readonly expiresAt: Instant
  readonly contextToken: ContextToken
  readonly csrfToken?: string
  readonly stopUrl?: string
  readonly redirectAfterStop?: string
  readonly position: MasqueradeBarPosition
  readonly nonce?: string
}

/** Configuration for the automatic HTML masquerade bar. */
export interface MasqueradeBarConfig<User, Request> {
  /** Whether to inject the bar into authenticated HTML responses. Defaults to `true`. */
  enabled?: boolean
  /** Edge of the viewport where the default bar pins over the page. Defaults to `'bottom'`. */
  position?: MasqueradeBarPosition
  /** Whether to inject on all authenticated HTML routes or effective routes only. Defaults to `'authenticated'`. */
  scope?: MasqueradeBarScope
  /** Isolate the injected bar inside Declarative Shadow DOM. Defaults to `true`. */
  shadowDom?: boolean
  /** Override the POST endpoint used by the exit button; auto-discovers the route named `masquerade.stop` when omitted. */
  stopUrl?: string
  /** Same-origin path to navigate to after stopping via `fetch`; reloads the current page when omitted. */
  redirectAfterStop?: string
  /** Format the displayed target identity; falls back to safe display fields or `Account #<id>`. */
  describeTarget?: (input: MasqueradeBarTargetContext<User, Request>) => string | Promise<string>
  /** Path to a custom HTML file or a folder containing `bar.html` (or `index.html`), optional `bar.css` and optional `bar.js`. */
  source?: string
  /** Programmatic HTML renderer; mutually exclusive with `source`. */
  render?: (data: MasqueradeBarRenderData, request: Request) => string | Promise<string>
}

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
