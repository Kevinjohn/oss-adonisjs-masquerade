import { admitOnce } from '../../src/request_admission.ts'
import { authenticateActorIdentity } from '../../src/actor_identity.ts'
import type { RequestAdmission } from '../../src/types.ts'
import type { MasqueradeService } from '../../src/types.ts'
import type { RouteGuardSelection } from '../../src/types.ts'
import { selectRouteGuard } from '../../src/integration/route_guard_selection.ts'
import type { fixture } from './core.ts'

type RequestContextOptions = {
  method?: string
  body?: unknown
  raw?: string | null
  hasBody?: boolean
  contentType?: string
  contentLength?: string | null
  header?: string
  route?: unknown
  selectGuard?: (ctx: SelectableContext) => RouteGuardSelection
  routeMiddleware?: unknown[]
  groupMiddleware?: unknown[]
  defaultGuard?: string
  admit?: (
    request: object,
    fallback: () => Promise<RequestAdmission<unknown>>
  ) => Promise<RequestAdmission<unknown>>
}

type SelectableContext = { route?: { middleware: { all(): Iterable<unknown> } } }

export function requestContext(f: ReturnType<typeof fixture>, options: RequestContextOptions) {
  const responseState: {
    status?: number
    json?: unknown
    headers: Map<string, string>
    varies: string[][]
  } = {
    headers: new Map(),
    varies: [],
  }
  const warnings: unknown[] = []
  let servicePromise: ReturnType<typeof f.create> | undefined
  const routeMiddleware = options.routeMiddleware ?? [
    { name: 'auth', args: [{ guards: ['web_effective'] }] },
  ]
  const groupMiddleware = options.groupMiddleware ?? []
  const ctx: Record<string, any> = {
    actorId: 'a',
    auth: {
      defaultGuard: options.defaultGuard ?? 'web_effective',
      // Admission authenticated the raw guard for this request, as the request's actor.
      use: () => ({
        driverName: 'session',
        isAuthenticated: true,
        user: f.users.get(ctx.actorId ?? 'a'),
      }),
    },
    route: options.route ?? {
      name: 'business.test',
      pattern: '/business',
      middleware: {
        all: () => new Set([...groupMiddleware, ...routeMiddleware]),
        route: () => new Set(routeMiddleware),
      },
    },
    logger: { warn: (value: unknown) => warnings.push(value), error: () => {} },
    request: {
      method: () => options.method ?? 'POST',
      body: () => (options.body === undefined ? {} : options.body),
      // AdonisJS BodyParser stores the actual JSON/form wire body on Request.raw().
      raw: () =>
        options.raw !== undefined
          ? options.raw
          : options.body && typeof options.body === 'object' && Object.keys(options.body).length > 0
            ? JSON.stringify(options.body)
            : null,
      hasBody: () =>
        options.hasBody ??
        (options.raw !== null && options.raw !== undefined
          ? options.raw.length > 0
          : Boolean(
              options.body &&
              typeof options.body === 'object' &&
              Object.keys(options.body).length > 0
            )),
      header: (name: string) => {
        const normalized = name.toLowerCase()
        if (normalized === 'x-masquerade-context') return options.header
        if (normalized === 'content-type') return options.contentType ?? 'application/json'
        if (normalized === 'content-length') {
          if (options.contentLength === null) return undefined
          return (
            options.contentLength ??
            String(
              Buffer.byteLength(
                options.raw ?? JSON.stringify(options.body === undefined ? {} : options.body)
              )
            )
          )
        }
        return undefined
      },
    },
    response: {
      header: (name: string, value: string) => responseState.headers.set(name.toLowerCase(), value),
      vary: (value: string[]) => responseState.varies.push(value),
      status: (value: number) => {
        responseState.status = value
        return ctx.response
      },
      json: (value: unknown) => {
        responseState.json = value
      },
    },
    containerResolver: {
      make: async () => {
        // One service per request, as the provider's singleton runtime gives a real request.
        const service = await (servicePromise ??= f.create())
        const internal = service as MasqueradeService<object> & {
          [admitOnce]: (request: object) => Promise<RequestAdmission<unknown>>
          [authenticateActorIdentity]: (
            request: object
          ) => Promise<{ id: string; incarnation: string }>
        }
        return {
          service,
          config: f.config,
          effectiveGuardName: 'web_effective',
          effectiveGuardNames: ['web_effective', 'web_alias'],
          selectGuard:
            options.selectGuard ??
            ((request: SelectableContext) =>
              selectRouteGuard({
                route: request.route,
                defaultGuard: options.defaultGuard ?? 'web_effective',
                effectiveRawGuards: { web_effective: 'web', web_alias: 'web' },
                registeredRawGuards: ['web', 'api', 'default'],
                primaryRawGuard: 'web',
              })),
          admit: async (request: object) => {
            const fallback = () => internal[admitOnce](request)
            return options.admit ? options.admit(request, fallback) : fallback()
          },
          actor: (request: object) => internal[authenticateActorIdentity](request),
        }
      },
    },
  }
  return { ctx: ctx as never, responseState, warnings }
}

/** Give controller tests the same raw-guard selection required of mounted control routes. */
export function controlRequestContext(
  f: ReturnType<typeof fixture>,
  options: RequestContextOptions = {}
) {
  return requestContext(f, {
    ...options,
    routeMiddleware: options.routeMiddleware ?? [{ name: 'auth', args: [{ guards: ['web'] }] }],
    defaultGuard: options.defaultGuard ?? 'web',
    selectGuard: options.selectGuard ?? (() => ({ kind: 'raw', raw: 'web' })),
  })
}
