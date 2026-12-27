import type { HttpContext, Router } from '@adonisjs/core/http'
import type { MasqueradeRuntime } from '../../integration/runtime.ts'
import type { MasqueradeConfig, RequestAdmission } from '../../types.ts'
import type {
  ActiveModeView,
  MasqueradeBarConfig,
  MasqueradeBarPosition,
  MasqueradeBarRenderData,
  MasqueradeBarScope,
  MasqueradeBarTargetContext,
} from '../types.ts'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_HTML, DEFAULT_BAR_JS } from './default_bar.ts'
import { renderBarFragment } from './render.ts'
import { BarSourceLoader, validateBarSource } from './source_loader.ts'
import type { BarAssets } from './source_loader.ts'

/** Internal symbol attached to the booted runtime when `bar.source` was validated at boot. */
export const barSourceLoader = Symbol('masquerade.barSourceLoader')

type RuntimeWithBarLoader = MasqueradeRuntime & {
  [barSourceLoader]?: BarSourceLoader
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
const CLOSING_BODY_RE = /<\/body\s*>/gi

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
    (status < 200 || status === 204 || status === 304 || (status >= 300 && status < 400))
  )
    return null

  if (ctx.request.method().toUpperCase() === 'HEAD') return null
  if (
    ctx.request.header('x-inertia') !== undefined ||
    ctx.request.header('hx-request') !== undefined
  )
    return null

  const readHeader = (key: string) =>
    typeof response.getHeader === 'function' ? response.getHeader(key) : undefined
  if (readHeader('x-inertia') !== undefined) return null
  if (readHeader('content-encoding') !== undefined) return null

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

  return findLastClosingBodyIndex(body) === -1 ? null : body
}

/** Insert `fragment` immediately before the last closing `</body>` tag. */
export function injectBeforeBodyClose(html: string, fragment: string): string {
  const index = findLastClosingBodyIndex(html)
  if (index === -1) return html
  return `${html.slice(0, index)}${fragment}${html.slice(index)}`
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
      ctx.logger?.warn(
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
    ctx.logger?.warn(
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
      const assets = await loadAssets(runtime as RuntimeWithBarLoader, options)
      fragment = renderBarFragment(assets, renderData, { shadowDom: options.shadowDom })
    }
  } catch (error) {
    ctx.logger?.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'Masquerade bar rendering failed; returning the original HTML response'
    )
    return
  }

  const response = ctx.response as HttpContext['response'] & {
    content?: [unknown, boolean, (string | undefined)?]
    send?: (body: unknown, generateEtag?: boolean) => void
    removeHeader?: (key: string) => void
  }
  const generateEtag = response.content?.[1]
  response.removeHeader?.('content-length')
  response.send?.(injectBeforeBodyClose(html, fragment), generateEtag)
}

function findLastClosingBodyIndex(html: string): number {
  let lastIndex = -1
  CLOSING_BODY_RE.lastIndex = 0
  let match = CLOSING_BODY_RE.exec(html)
  while (match !== null) {
    lastIndex = match.index
    match = CLOSING_BODY_RE.exec(html)
  }
  return lastIndex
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
    const route = router?.find?.('masquerade.stop', undefined, 'POST', true)
    return typeof route?.pattern === 'string' ? route.pattern : undefined
  } catch {
    return undefined
  }
}

async function loadAssets(
  runtime: RuntimeWithBarLoader,
  options: ResolvedBarOptions<unknown, HttpContext>
): Promise<BarAssets> {
  if (options.source === undefined) return DEFAULT_ASSETS
  const loader = runtime[barSourceLoader]
  if (loader) return loader.load()
  const resolved = await validateBarSource(options.source)
  return new BarSourceLoader(resolved, { cache: false }).load()
}
