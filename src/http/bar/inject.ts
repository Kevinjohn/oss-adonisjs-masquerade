import type { HttpContext, Router } from '@adonisjs/core/http'
import { isSafeRelativeUrl } from '../../define_config.ts'
import type { MasqueradeRuntime } from '../../integration/runtime.ts'
import type { MasqueradeConfig, RequestAdmission } from '../../types.ts'
import { CONTEXT_HEADER } from '../context_protocol.ts'
import type {
  ActiveModeView,
  MasqueradeBarConfig,
  MasqueradeBarPosition,
  MasqueradeBarRenderData,
  MasqueradeBarScope,
  MasqueradeBarTargetContext,
} from '../types.ts'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_HTML, DEFAULT_BAR_JS } from './default_bar.ts'
import { findBodyInsertionIndex, injectBeforeBodyClose } from './html_insertion.ts'
import { renderBarFragment } from './render.ts'
import { BarSourceLoader, validateBarSource } from './source_loader.ts'
import type { BarAssets } from './source_loader.ts'

export { findBodyInsertionIndex, injectBeforeBodyClose } from './html_insertion.ts'

/** Internal symbol attached to the booted runtime when `bar.source` was validated at boot. */
export const barSourceLoader = Symbol('masquerade.barSourceLoader')

/** Internal symbol attached to the booted runtime to check Masquerade-adapted raw guards. */
export const hasMasqueradeRawAdapter = Symbol('masquerade.hasRawAdapter')

type RuntimeWithBarInternals = MasqueradeRuntime & {
  [barSourceLoader]?: BarSourceLoader
  [hasMasqueradeRawAdapter]?: (guard: string) => boolean
}

/** Normalised bar options with defaults applied. */
export interface ResolvedBarOptions<User, Request> {
  readonly enabled: boolean
  readonly position: MasqueradeBarPosition
  readonly scope: MasqueradeBarScope
  readonly shadowDom: boolean
  readonly stopUrl?: string
  readonly redirectAfterStop?: string
  readonly describeTarget?: MasqueradeBarConfig<User, Request>['describeTarget']
  readonly source?: string
  readonly render?: MasqueradeBarConfig<User, Request>['render']
}

const DEFAULT_ASSETS: BarAssets = Object.freeze({
  html: DEFAULT_BAR_HTML,
  css: DEFAULT_BAR_CSS,
  js: DEFAULT_BAR_JS,
})

const DISPLAY_FIELDS = ['fullName', 'name', 'displayName', 'username', 'email'] as const
const SKIPPED_STATUSES = new Set([204, 205, 206, 304])

/** Normalise `config.bar` (`undefined`, `boolean`, or object) into concrete defaults. */
export function resolveBarOptions<User, Request>(
  bar: MasqueradeConfig<User, Request>['bar']
): ResolvedBarOptions<User, Request> {
  if (bar === false) {
    return Object.freeze({
      enabled: false,
      position: 'bottom',
      scope: 'authenticated',
      shadowDom: true,
    })
  }
  if (bar === undefined || bar === true) {
    return Object.freeze({
      enabled: true,
      position: 'bottom',
      scope: 'authenticated',
      shadowDom: true,
    })
  }
  return Object.freeze({
    enabled: bar.enabled ?? true,
    position: bar.position ?? 'bottom',
    scope: bar.scope ?? 'authenticated',
    shadowDom: bar.shadowDom ?? true,
    ...(bar.stopUrl !== undefined ? { stopUrl: bar.stopUrl } : {}),
    ...(bar.redirectAfterStop !== undefined ? { redirectAfterStop: bar.redirectAfterStop } : {}),
    ...(bar.describeTarget ? { describeTarget: bar.describeTarget } : {}),
    ...(bar.source !== undefined ? { source: bar.source } : {}),
    ...(bar.render ? { render: bar.render } : {}),
  })
}

/** Extract the HTML string body when the response is a modifiable full HTML document. */
export function readInjectableHtmlBody(ctx: HttpContext): string | null {
  const response = ctx.response as HttpContext['response'] & {
    isPending?: boolean
    hasStream?: boolean
    hasFileToStream?: boolean
    content?: [unknown, boolean, (string | undefined)?]
    getBody?: () => unknown
    getHeader?: (key: string) => unknown
    getStatus?: () => number
  }
  if (response.isPending === false || response.hasStream || response.hasFileToStream) return null
  if (response.content?.[2] !== undefined) return null
  if (typeof response.getBody !== 'function') return null

  const status = typeof response.getStatus === 'function' ? response.getStatus() : undefined
  if (
    typeof status === 'number' &&
    (status < 200 || SKIPPED_STATUSES.has(status) || (status >= 300 && status < 400))
  )
    return null

  if (ctx.request.method()?.toUpperCase() === 'HEAD') return null
  if (
    ctx.request.header('x-inertia') !== undefined ||
    ctx.request.header('hx-request') !== undefined
  )
    return null

  const readHeader = (key: string) =>
    typeof response.getHeader === 'function' ? response.getHeader(key) : undefined
  if (readHeader('x-inertia') !== undefined) return null
  if (readHeader('content-encoding') !== undefined) return null
  if (readHeader('content-range') !== undefined) return null

  const disposition = headerString(readHeader('content-disposition'))
  if (disposition && disposition.trim().toLowerCase().startsWith('attachment')) return null

  const body = response.getBody()
  if (typeof body !== 'string' || body.length === 0) return null

  const contentType = headerString(readHeader('content-type'))
  if (contentType !== undefined) {
    const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase()
    if (mediaType !== 'text/html') return null
  } else if (!body.trimStart().startsWith('<')) {
    return null
  }

  return findBodyInsertionIndex(body) === -1 ? null : body
}

/** Determine the human-readable target label shown in the masquerade bar. */
export async function resolveTargetLabel<User, Request>(
  options: ResolvedBarOptions<User, Request>,
  targetContext: MasqueradeBarTargetContext<User, Request>
): Promise<string> {
  if (options.describeTarget) {
    const described = await options.describeTarget(targetContext)
    if (typeof described === 'string' && described.trim().length > 0) return described.trim()
  }
  const user = targetContext.target?.user
  if (user && typeof user === 'object') {
    for (const field of DISPLAY_FIELDS) {
      const value = (user as Record<string, unknown>)[field]
      if (typeof value === 'string' && value.trim().length > 0) return value.trim()
    }
  }
  return `Account #${targetContext.targetId}`
}

/** Inject the masquerade bar into authenticated HTML responses when masquerade is active. */
export async function maybeInjectMasqueradeBar(
  ctx: HttpContext,
  runtime: MasqueradeRuntime,
  input: {
    kind: 'effective' | 'raw'
    rawGuard?: string
    admitted?: RequestAdmission<unknown>
  }
): Promise<void> {
  const options = resolveBarOptions(runtime.config.bar)
  if (!options.enabled) return
  if (input.kind === 'raw' && options.scope === 'effective') return

  const runtimeInternals = runtime as RuntimeWithBarInternals
  if (
    input.kind === 'raw' &&
    input.rawGuard !== undefined &&
    runtimeInternals[hasMasqueradeRawAdapter] &&
    !runtimeInternals[hasMasqueradeRawAdapter](input.rawGuard)
  )
    return

  const html = readInjectableHtmlBody(ctx)
  if (html === null) return

  let activeMode: ActiveModeView | undefined
  let target: RequestAdmission<unknown>['effective'] | undefined
  let actor: RequestAdmission<unknown>['actor'] | undefined

  if (input.kind === 'effective') {
    if (!input.admitted?.view.isMasquerading) return
    activeMode = input.admitted.view
    target = input.admitted.effective
    actor = input.admitted.actor
  } else {
    if (!isRawGuardAuthenticated(ctx, input.rawGuard)) return
    let status
    try {
      status = await runtime.service.status(ctx)
    } catch (error) {
      safeWarn(
        ctx,
        { error: error instanceof Error ? error.message : String(error) },
        'Masquerade bar skipped because status could not be read on the raw route'
      )
      return
    }
    if (!status.isMasquerading) return
    activeMode = status
  }

  let targetLabel: string
  try {
    targetLabel = await resolveTargetLabel(options, {
      targetId: activeMode.targetId,
      ...(target ? { target } : {}),
      ...(actor ? { actor } : {}),
      mode: activeMode,
      request: ctx,
    })
  } catch (error) {
    safeWarn(
      ctx,
      { error: error instanceof Error ? error.message : String(error) },
      'Masquerade bar describeTarget callback failed; falling back to account identifier'
    )
    targetLabel = `Account #${activeMode.targetId}`
  }

  const stopUrl = await resolveStopUrl(ctx, options)
  const csrfToken = readCsrfToken(ctx)
  const nonce = readCspNonce(ctx)
  const renderData: MasqueradeBarRenderData = Object.freeze({
    targetId: activeMode.targetId,
    targetLabel,
    ...(actor ? { actorId: actor.id } : {}),
    access: activeMode.access,
    accessLabel: activeMode.access === 'edit' ? 'Can edit' : 'View only',
    routeKind: input.kind,
    startedAt: activeMode.startedAt,
    expiresAt: activeMode.expiresAt,
    contextToken: activeMode.contextToken,
    ...(csrfToken !== undefined ? { csrfToken } : {}),
    ...(stopUrl !== undefined ? { stopUrl } : {}),
    ...(options.redirectAfterStop !== undefined
      ? { redirectAfterStop: options.redirectAfterStop }
      : {}),
    position: options.position,
    ...(nonce !== undefined ? { nonce } : {}),
  })

  let fragment: string
  try {
    if (options.render) {
      const rendered = await options.render(renderData, ctx)
      if (typeof rendered !== 'string' || rendered.length === 0) return
      fragment = rendered
    } else {
      const assets = await loadAssets(runtimeInternals, options)
      fragment = renderBarFragment(assets, renderData, { shadowDom: options.shadowDom })
    }
  } catch (error) {
    safeWarn(
      ctx,
      { error: error instanceof Error ? error.message : String(error) },
      'Custom masquerade bar failed to render; falling back to the built-in bar'
    )
    fragment = renderBarFragment(DEFAULT_ASSETS, renderData, { shadowDom: true })
  }

  const response = ctx.response as HttpContext['response'] & {
    content?: [unknown, boolean, (string | undefined)?]
    send?: (body: unknown, generateEtag?: boolean) => void
    removeHeader?: (key: string) => void
  }
  const generateEtag = response.content?.[1]
  response.header('Cache-Control', 'private, no-store')
  response.vary(['Accept', CONTEXT_HEADER])
  response.removeHeader?.('content-length')
  response.removeHeader?.('etag')
  response.removeHeader?.('last-modified')
  response.removeHeader?.('content-md5')
  response.removeHeader?.('digest')
  response.send?.(injectBeforeBodyClose(html, fragment), generateEtag)
}

function safeWarn(ctx: HttpContext, payload: Record<string, unknown>, message: string): void {
  try {
    ctx.logger?.warn(payload, message)
  } catch {}
}

function headerString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

function isRawGuardAuthenticated(ctx: HttpContext, rawGuard?: string): boolean {
  const auth = ctx.auth as unknown as {
    isAuthenticated?: boolean
    use?: (guard: string) => { isAuthenticated?: boolean }
  }
  if (rawGuard && typeof auth?.use === 'function') {
    try {
      return auth.use(rawGuard)?.isAuthenticated === true
    } catch {
      return false
    }
  }
  return auth?.isAuthenticated === true
}

function readCsrfToken(ctx: HttpContext): string | undefined {
  const token = (ctx.request as unknown as { csrfToken?: unknown }).csrfToken
  return typeof token === 'string' && token.length > 0 ? token : undefined
}

function readCspNonce(ctx: HttpContext): string | undefined {
  const nonce = (ctx.response as unknown as { nonce?: unknown }).nonce
  return typeof nonce === 'string' && nonce.length > 0 ? nonce : undefined
}

async function resolveStopUrl(
  ctx: HttpContext,
  options: ResolvedBarOptions<unknown, HttpContext>
): Promise<string | undefined> {
  if (options.stopUrl !== undefined) return options.stopUrl
  try {
    const router = (await ctx.containerResolver.make('router')) as Router | undefined
    const route = router?.find?.('masquerade.stop', undefined, 'POST', true) as
      { pattern?: unknown; tokens?: unknown } | null | undefined
    if (!route || typeof route.pattern !== 'string') return undefined
    if (hasDynamicRouteTokens(route.tokens)) return undefined
    if (route.pattern.includes(':') || route.pattern.includes('*')) return undefined
    return isSafeRelativeUrl(route.pattern) ? route.pattern : undefined
  } catch {
    return undefined
  }
}

function hasDynamicRouteTokens(tokens: unknown): boolean {
  if (!Array.isArray(tokens)) return false
  for (const entry of tokens) {
    if (Array.isArray(entry)) {
      if (hasDynamicRouteTokens(entry)) return true
      continue
    }
    if (
      entry &&
      typeof entry === 'object' &&
      'type' in entry &&
      (entry as { type: unknown }).type !== 0
    )
      return true
  }
  return false
}

async function loadAssets(
  runtime: RuntimeWithBarInternals,
  options: ResolvedBarOptions<unknown, HttpContext>
): Promise<BarAssets> {
  if (options.source === undefined) return DEFAULT_ASSETS
  const loader = runtime[barSourceLoader]
  if (loader) return loader.load()
  const resolved = await validateBarSource(options.source)
  return new BarSourceLoader(resolved, { cache: false }).load()
}
