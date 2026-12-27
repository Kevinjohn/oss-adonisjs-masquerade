import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { test } from '@japa/runner'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { defineConfig } from '../index.ts'
import { escapeHtml } from '../src/http/main.ts'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_JS } from '../src/http/bar/default_bar.ts'
import { findBodyInsertionIndex, injectBeforeBodyClose } from '../src/http/bar/html_insertion.ts'
import {
  barSourceLoader,
  hasMasqueradeRawAdapter,
  maybeInjectMasqueradeBar,
  readInjectableHtmlBody,
  resolveBarOptions,
  resolveTargetLabel,
} from '../src/http/bar/inject.ts'
import {
  escapeJsonForScript,
  interpolateBarHtml,
  renderBarFragment,
} from '../src/http/bar/render.ts'
import {
  BarSourceLoader,
  resolveBarSourcePath,
  validateBarSource,
} from '../src/http/bar/source_loader.ts'
import { fixture } from './helpers/core.ts'
import { requestContext } from './helpers/http_context.ts'
import { nativeRuntimeFixture } from './helpers/native_runtime.ts'
import { sqlFixture } from './helpers/sql_store.ts'

const SAMPLE_HTML =
  '<!doctype html><html><head><title>App</title></head><body><main>Hello</main></body></html>'

function htmlRequestContext(
  f: ReturnType<typeof fixture>,
  options: {
    method?: string
    body?: unknown
    contentType?: string | null
    status?: number
    headers?: Record<string, string | string[]>
    requestHeaders?: Record<string, string>
    csrfToken?: string
    nonce?: string
    stopRoutePattern?: string
    stopRouteTokens?: unknown
    missingRouter?: boolean
    routeMiddleware?: unknown[]
    defaultGuard?: string
    rawAuthenticated?: boolean
    adaptedRawGuards?: string[]
    isPending?: boolean
    hasStream?: boolean
    hasFileToStream?: boolean
    jsonpCallback?: string
    generateEtag?: boolean
    throwingLogger?: boolean
  } = {}
) {
  const built = requestContext(f, {
    method: options.method ?? 'GET',
    routeMiddleware: options.routeMiddleware,
    defaultGuard: options.defaultGuard,
  })
  const ctx = built.ctx as Record<string, any>
  let currentBody: unknown = options.body !== undefined ? options.body : SAMPLE_HTML
  let lastGenerateEtag: boolean | undefined
  const responseHeaders = built.responseState.headers
  if (options.contentType !== null) {
    responseHeaders.set('content-type', options.contentType ?? 'text/html; charset=utf-8')
  }
  const rawHeaders = new Map<string, unknown>(responseHeaders)
  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      const lowered = key.toLowerCase()
      responseHeaders.set(lowered, Array.isArray(value) ? value[0]! : value)
      rawHeaders.set(lowered, value)
    }
  }

  if (options.throwingLogger) {
    ctx.logger = {
      warn: () => {
        throw new Error('logger broken')
      },
      error: () => {
        throw new Error('logger broken')
      },
    }
  }

  const originalHeader = ctx.request.header
  ctx.request.header = (name: string) => {
    const key = name.toLowerCase()
    if (options.requestHeaders && Object.hasOwn(options.requestHeaders, key))
      return options.requestHeaders[key]
    return originalHeader(name)
  }
  if (options.csrfToken !== undefined) ctx.request.csrfToken = options.csrfToken

  ctx.auth.isAuthenticated = options.rawAuthenticated ?? true
  ctx.auth.use = () => ({
    driverName: 'session',
    isAuthenticated: options.rawAuthenticated ?? true,
    user: f.users.get(ctx.actorId ?? 'a'),
  })

  if (options.nonce !== undefined) ctx.response.nonce = options.nonce
  ctx.response.isPending = options.isPending ?? true
  ctx.response.hasStream = options.hasStream ?? false
  ctx.response.hasFileToStream = options.hasFileToStream ?? false
  ctx.response.content = [currentBody, options.generateEtag ?? false, options.jsonpCallback]
  ctx.response.getStatus = () => options.status ?? 200
  ctx.response.getHeader = (key: string) => rawHeaders.get(key.toLowerCase())
  ctx.response.header = (key: string, value: string) => {
    const lowered = key.toLowerCase()
    responseHeaders.set(lowered, value)
    rawHeaders.set(lowered, value)
  }
  ctx.response.removeHeader = (key: string) => {
    rawHeaders.delete(key.toLowerCase())
    responseHeaders.delete(key.toLowerCase())
  }
  ctx.response.getBody = () => currentBody
  ctx.response.send = (nextBody: unknown, generateEtag?: boolean) => {
    currentBody = nextBody
    lastGenerateEtag = generateEtag
    ctx.response.content = [nextBody, generateEtag ?? false, undefined]
  }

  const originalMake = ctx.containerResolver.make
  ctx.containerResolver.make = async (binding: unknown) => {
    if (binding === 'router') {
      if (options.missingRouter) throw new Error('router unavailable')
      return {
        find: (name: string, _domain: unknown, method: string) =>
          name === 'masquerade.stop' && method === 'POST' && options.stopRoutePattern
            ? { pattern: options.stopRoutePattern, tokens: options.stopRouteTokens }
            : null,
      }
    }
    const runtime = (await originalMake(binding)) as Record<PropertyKey, unknown>
    const adapted = options.adaptedRawGuards ?? ['web']
    runtime[hasMasqueradeRawAdapter] = (guard: string) => adapted.includes(guard)
    return runtime
  }

  return {
    ...built,
    getHtml: () => currentBody,
    getGenerateEtag: () => lastGenerateEtag,
  }
}

test.group('masquerade bar configuration', () => {
  test('accepts omitted, boolean and object bar options and freezes the config', async ({
    assert,
  }) => {
    const f = fixture()
    const omitted = await defineConfig(f.config).resolver({} as never)
    assert.notProperty(omitted, 'bar')
    assert.deepEqual(resolveBarOptions(omitted.bar), {
      enabled: true,
      position: 'bottom',
      scope: 'authenticated',
      shadowDom: true,
    })

    const disabled = await defineConfig({ ...f.config, bar: false }).resolver({} as never)
    assert.isFalse(disabled.bar)
    assert.isFalse(resolveBarOptions(disabled.bar).enabled)

    const enabled = await defineConfig({ ...f.config, bar: true }).resolver({} as never)
    assert.isTrue(enabled.bar)
    assert.isTrue(resolveBarOptions(enabled.bar).enabled)

    const custom = await defineConfig({
      ...f.config,
      bar: {
        enabled: true,
        position: 'top',
        scope: 'effective',
        shadowDom: false,
        stopUrl: '/support/stop',
        redirectAfterStop: '/support',
        describeTarget: ({ targetId }) => `User ${targetId}`,
        source: 'resources/masquerade-bar',
      },
    }).resolver({} as never)
    assert.isTrue(Object.isFrozen(custom.bar))
    const resolved = resolveBarOptions(custom.bar)
    assert.equal(resolved.position, 'top')
    assert.equal(resolved.scope, 'effective')
    assert.isFalse(resolved.shadowDom)
    assert.equal(resolved.stopUrl, '/support/stop')
    assert.equal(resolved.redirectAfterStop, '/support')
    assert.equal(resolved.source, 'resources/masquerade-bar')
    assert.isFunction(resolved.describeTarget)
  })

  for (const [name, bar, expectedField] of [
    ['null', null, 'bar'],
    ['array', [], 'bar'],
    ['number', 42, 'bar'],
    ['unknownKey', { extra: true }, 'bar'],
    ['enabled', { enabled: 'yes' }, 'bar.enabled'],
    ['position', { position: 'left' }, 'bar.position'],
    ['scope', { scope: 'public' }, 'bar.scope'],
    ['shadowDom', { shadowDom: 1 }, 'bar.shadowDom'],
    ['stopUrlAbsolute', { stopUrl: 'https://evil.test/stop' }, 'bar.stopUrl'],
    ['stopUrlProtocolRelative', { stopUrl: '//evil.test/stop' }, 'bar.stopUrl'],
    ['stopUrlBackslash', { stopUrl: '/\\evil.test/stop' }, 'bar.stopUrl'],
    ['stopUrlCrLf', { stopUrl: '/stop\r\nX-Test: 1' }, 'bar.stopUrl'],
    ['redirectAfterStop', { redirectAfterStop: 'javascript:alert(1)' }, 'bar.redirectAfterStop'],
    ['redirectBackslash', { redirectAfterStop: '/\\evil.test' }, 'bar.redirectAfterStop'],
    ['describeTarget', { describeTarget: 'email' }, 'bar.describeTarget'],
    ['sourceBlank', { source: '   ' }, 'bar.source'],
    ['sourceNul', { source: 'bar\0.html' }, 'bar.source'],
    ['render', { render: '<div/>' }, 'bar.render'],
    ['sourceAndRender', { source: 'resources/masquerade-bar', render: () => '<div/>' }, 'bar'],
  ] as const) {
    test(`rejects invalid bar configuration: ${name}`, ({ assert }) => {
      const f = fixture()
      let error: unknown
      try {
        defineConfig({ ...f.config, bar } as never)
      } catch (caught) {
        error = caught
      }
      assert.instanceOf(error, InvalidArgumentsException)
      assert.equal((error as Error).message, `Invalid masquerade configuration: ${expectedField}`)
    })
  }
})

test.group('masquerade bar rendering, HTML insertion and escaping', () => {
  test('escapes HTML, JSON state, style tags, script tags and HTML5 script comments safely', ({
    assert,
  }) => {
    assert.equal(escapeHtml(`<&"'>`), '&lt;&amp;&quot;&#39;&gt;')
    assert.equal(
      escapeJsonForScript({ x: '</script>&\u2028\u2029' }),
      '{"x":"\\u003c/script\\u003e\\u0026\\u2028\\u2029"}'
    )
    const rendered = interpolateBarHtml(
      '<span>{{targetLabel}} {{nonce}} {{routeKind}} {{missing}} {{unknownPlaceholder}}</span>',
      {
        targetId: 'b',
        targetLabel: '<img src=x onerror=alert(1)>',
        access: 'view',
        accessLabel: 'View only',
        routeKind: 'effective',
        startedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:15:00.000Z',
        contextToken: '1.abc',
        position: 'bottom',
        nonce: 'n-123',
      }
    )
    assert.include(rendered, '&lt;img src=x onerror=alert(1)&gt;')
    assert.include(rendered, 'n-123')
    assert.include(rendered, 'effective')
    assert.include(rendered, '{{unknownPlaceholder}}')
    assert.include(rendered, '{{missing}}')

    const fragment = renderBarFragment(
      {
        html: '<p>{{targetLabel}}</p>',
        css: 'body { content: "</style>"; }',
        js: 'console.log("<!-- <script></script>");',
      },
      {
        targetId: 'b',
        targetLabel: '</script><script>evil()</script>',
        actorId: 'a',
        access: 'edit',
        accessLabel: 'Can edit',
        routeKind: 'effective',
        startedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:15:00.000Z',
        contextToken: '1.abc',
        csrfToken: 'csrf-123',
        stopUrl: '/masquerade/stop',
        redirectAfterStop: '/support',
        position: 'top',
        nonce: 'nonce-xyz',
      },
      { shadowDom: true }
    )
    assert.include(fragment, '<adonisjs-masquerade-bar id="adonisjs-masquerade-bar"')
    assert.include(fragment, '<template shadowrootmode="open">')
    assert.include(fragment, '<style nonce="nonce-xyz">')
    assert.include(fragment, '<script nonce="nonce-xyz">')
    assert.include(fragment, '<\\/style>')
    assert.include(fragment, '<\\/script>')
    assert.include(fragment, '<\\!--')
    assert.notInclude(fragment, '<script>evil()</script>')
    assert.include(fragment, '\\u003c/script\\u003e')
    assert.notInclude(fragment, '"nonce":"nonce-xyz"')
    assert.include(fragment, 'data-position="top"')
    assert.include(fragment, 'attachShadow')
  })

  test('renders inline markup without shadow DOM when shadowDom is false', ({ assert }) => {
    const fragment = renderBarFragment(
      { html: '<p>{{targetLabel}}</p>', css: '.x { color: red; }' },
      {
        targetId: 'b',
        targetLabel: 'Customer',
        access: 'view',
        accessLabel: 'View only',
        routeKind: 'effective',
        startedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:15:00.000Z',
        contextToken: '1.abc',
        position: 'bottom',
      },
      { shadowDom: false }
    )
    assert.notInclude(fragment, 'shadowrootmode')
    assert.include(fragment, '<style>.x { color: red; }</style><p>Customer</p>')
    assert.notInclude(fragment, 'document.currentScript')
  })

  test('finds the real body insertion boundary past comments, scripts and omitted closing tags', ({
    assert,
  }) => {
    const bar = '<adonisjs-masquerade-bar></adonisjs-masquerade-bar>'

    // Trailing comment containing fake </body> after real </body>.
    const withComment = '<html><body><p>ok</p></body><!-- debug </body> --></html>'
    assert.equal(
      injectBeforeBodyClose(withComment, bar),
      `<html><body><p>ok</p>${bar}</body><!-- debug </body> --></html>`
    )

    // Script containing literal </body> string before real </BODY>.
    const withScript = '<html><body><script>const x = "</body>";</script><p>ok</p></BODY></html>'
    assert.equal(
      injectBeforeBodyClose(withScript, bar),
      `<html><body><script>const x = "</body>";</script><p>ok</p>${bar}</BODY></html>`
    )

    // Omitted </body> before </html> with a fake </body> inside <script>.
    const omittedBodyBeforeHtml =
      '<!doctype html><html><body><script>const x = "</body>";</script><main>hi</main></html>'
    assert.equal(
      injectBeforeBodyClose(omittedBodyBeforeHtml, bar),
      `<!doctype html><html><body><script>const x = "</body>";</script><main>hi</main>${bar}</html>`
    )

    // Omitted both </body> and </html>.
    const omittedBoth = '<!doctype html><html><body><main>hi</main>'
    assert.equal(injectBeforeBodyClose(omittedBoth, bar), `${omittedBoth}${bar}`)

    // HTML fragment with no body tag at all is untouched.
    assert.equal(findBodyInsertionIndex('<div>fragment</div>'), -1)
    assert.equal(injectBeforeBodyClose('<div>fragment</div>', bar), '<div>fragment</div>')

    // Unicode case-folding inside raw text (<title>İstanbul</title>) preserves byte offsets.
    const withTurkishTitle =
      '<!doctype html><html><head><title>İstanbul</title></head><body><main>hi</main></body></html>'
    assert.equal(
      injectBeforeBodyClose(withTurkishTitle, bar),
      `<!doctype html><html><head><title>İstanbul</title></head><body><main>hi</main>${bar}</body></html>`
    )

    // Raw-text <iframe> containing literal </body> with omitted document body close.
    const withIframe = '<!doctype html><html><body><iframe></body></iframe><main>hi</main></html>'
    assert.equal(
      injectBeforeBodyClose(withIframe, bar),
      `<!doctype html><html><body><iframe></body></iframe><main>hi</main>${bar}</html>`
    )

    // Quoted attributes (double & single), processing instructions, non-tag '<', false close tags and unterminated inputs.
    const quotedAttr =
      '<?xml version="1.0"?><html data-x=">"><body><p title=\'a>b\'>1 < 2</p><script>var s="</scriptx>";</script></body></html>'
    assert.equal(
      injectBeforeBodyClose(quotedAttr, bar),
      `<?xml version="1.0"?><html data-x=">"><body><p title='a>b'>1 < 2</p><script>var s="</scriptx>";</script>${bar}</body></html>`
    )
    assert.equal(findBodyInsertionIndex('<!-- unterminated </body>'), -1)
    assert.equal(findBodyInsertionIndex('<html><body><script>unterminated'), 32)
    assert.equal(findBodyInsertionIndex('<div attr="unterminated'), -1)
  })
})

test.group('masquerade bar HTML injection middleware', () => {
  test('injects default bottom red bar on active effective HTML responses, reasserts no-store and strips validators', async ({
    assert,
  }) => {
    const f = fixture()
    const targetUser = f.users.get('b')! as Record<string, unknown>
    targetUser.fullName = 'Alice Customer'
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', access: 'edit', expectedContext: idle.contextToken })

    const { ctx, getHtml, getGenerateEtag, responseState } = htmlRequestContext(f, {
      csrfToken: 'csrf-token-value',
      nonce: 'csp-nonce-value',
      stopRoutePattern: '/masquerade/stop',
      headers: {
        'content-length': '999',
        'etag': '"stale-etag"',
        'content-md5': 'abc',
        'digest': 'sha-256=xyz',
      },
      generateEtag: true,
    })

    await new MasqueradeContextMiddleware().handle(ctx, async () => {
      // Simulate downstream handler overwriting Cache-Control with a cacheable header.
      ;(ctx as Record<string, any>).response.header('Cache-Control', 'public, max-age=300')
    })

    const output = String(getHtml())
    assert.include(output, '<adonisjs-masquerade-bar id="adonisjs-masquerade-bar"')
    assert.include(output, 'data-position="bottom"')
    assert.include(output, 'data-route-kind="effective"')
    assert.include(output, 'inset: auto 0 16px 0 !important;')
    assert.include(output, 'z-index: 2147483647 !important;')
    assert.include(output, 'rgba(220, 38, 38')
    assert.notInclude(output, 'MASQUERADE ACTIVE')
    assert.include(output, 'flex-wrap: nowrap;')
    assert.include(
      output,
      '<span class="mb-prefix">Masquerading as </span><strong class="mb-target">Alice Customer</strong>'
    )
    assert.include(output, 'Can edit')
    assert.include(output, 'role="region"')
    assert.include(output, 'role="alert"')
    assert.include(output, 'action="/masquerade/stop"')
    assert.include(output, 'value="csrf-token-value"')
    assert.include(output, 'nonce="csp-nonce-value"')
    assert.include(output, '<span data-masquerade-exit-label>Exit</span>')
    assert.isTrue(output.endsWith('</body></html>'))
    assert.equal(responseState.headers.get('cache-control'), 'private, no-store')
    assert.isUndefined(responseState.headers.get('content-length'))
    assert.isUndefined(responseState.headers.get('etag'))
    assert.isUndefined(responseState.headers.get('content-md5'))
    assert.isUndefined(responseState.headers.get('digest'))
    assert.isTrue(getGenerateEtag())
  })

  test('works with a real AdonisJS HttpContextFactory response object', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })
    const helperCtx = htmlRequestContext(f).ctx as Record<string, any>
    const runtime = await helperCtx.containerResolver.make('masquerade.runtime')
    const admitted = await runtime.admit({ actorId: 'a' })

    const realCtx = new HttpContextFactory().create()
    realCtx.response.header('Cache-Control', 'public, max-age=60')
    realCtx.response.header('ETag', '"old-etag"')
    realCtx.response.header('Last-Modified', 'Wed, 21 Oct 2025 07:28:00 GMT')
    realCtx.response.send(SAMPLE_HTML)

    await maybeInjectMasqueradeBar(realCtx, runtime, { kind: 'effective', admitted })

    const body = String(realCtx.response.getBody())
    assert.include(body, '<adonisjs-masquerade-bar id="adonisjs-masquerade-bar"')
    assert.equal(realCtx.response.getHeader('cache-control'), 'private, no-store')
    assert.isUndefined(realCtx.response.getHeader('etag'))
    assert.isUndefined(realCtx.response.getHeader('last-modified'))
  })

  test('injects when Content-Type is omitted for implicit HTML documents', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    const { ctx, getHtml } = htmlRequestContext(f, { contentType: null })
    await new MasqueradeContextMiddleware().handle(ctx, async () => {})

    const output = String(getHtml())
    assert.include(output, 'id="adonisjs-masquerade-bar"')
    assert.include(output, 'Account #b')
    assert.include(output, 'View only')
  })

  test('does not inject when idle or when bar is disabled', async ({ assert }) => {
    const f = fixture()
    const { ctx: idleCtx, getHtml: getIdleHtml } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(idleCtx, async () => {})
    assert.equal(getIdleHtml(), SAMPLE_HTML)

    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    f.config.bar = false
    const { ctx: disabledCtx, getHtml: getDisabledHtml } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(disabledCtx, async () => {})
    assert.equal(getDisabledHtml(), SAMPLE_HTML)
  })

  test('skips non-HTML, partial, range, streamed, redirect, download and HEAD responses', async ({
    assert,
  }) => {
    const f = fixture()
    const cases: { name: string; options: Parameters<typeof htmlRequestContext>[1] }[] = [
      { name: 'json', options: { contentType: 'application/json', body: '{"ok":true}' } },
      { name: 'plainText', options: { contentType: 'text/plain', body: SAMPLE_HTML } },
      { name: 'implicitText', options: { contentType: null, body: 'not html </body>' } },
      { name: 'fragment', options: { body: '<p>partial</p>' } },
      { name: 'head', options: { method: 'HEAD' } },
      { name: 'redirect', options: { status: 302 } },
      { name: 'noContent', options: { status: 204 } },
      { name: 'resetContent', options: { status: 205 } },
      { name: 'partialContent', options: { status: 206 } },
      { name: 'notModified', options: { status: 304 } },
      { name: 'informational', options: { status: 102 } },
      { name: 'contentRange', options: { headers: { 'content-range': 'bytes 0-10/100' } } },
      { name: 'inertiaRequest', options: { requestHeaders: { 'x-inertia': 'true' } } },
      { name: 'htmxRequest', options: { requestHeaders: { 'hx-request': 'true' } } },
      { name: 'inertiaResponse', options: { headers: { 'x-inertia': 'true' } } },
      { name: 'compressed', options: { headers: { 'content-encoding': 'gzip' } } },
      {
        name: 'attachment',
        options: { headers: { 'content-disposition': ['attachment; filename="report.html"'] } },
      },
      { name: 'stream', options: { hasStream: true } },
      { name: 'fileStream', options: { hasFileToStream: true } },
      { name: 'jsonp', options: { jsonpCallback: 'cb' } },
      { name: 'alreadySent', options: { isPending: false } },
      { name: 'emptyBody', options: { body: '' } },
    ]
    for (const item of cases) {
      const { ctx } = htmlRequestContext(f, item.options)
      assert.isNull(readInjectableHtmlBody(ctx), `expected ${item.name} not to be injectable`)
    }
  })

  test('injects on Masquerade-adapted raw HTML routes, skips unrelated raw guards, and respects scope: effective', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    // Authenticated Masquerade raw HTML route receives the bar with routeKind="raw".
    const { ctx: rawCtx, getHtml: getRawHtml } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
      stopRoutePattern: '/masquerade/stop',
    })
    await new MasqueradeContextMiddleware().handle(rawCtx, async () => {})
    assert.include(String(getRawHtml()), 'id="adonisjs-masquerade-bar"')
    assert.include(String(getRawHtml()), 'data-route-kind="raw"')
    assert.include(String(getRawHtml()), 'Account #b')

    let statusReads = 0
    const originalRead = f.store.read.bind(f.store)
    f.store.read = async (owner) => {
      statusReads++
      return originalRead(owner)
    }

    // Unrelated raw guard (e.g. 'api' or 'members' with no Masquerade adapter) does not call status or log errors.
    const {
      ctx: unrelatedCtx,
      getHtml: getUnrelatedHtml,
      warnings: unrelatedWarnings,
    } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['api'] }] }],
      adaptedRawGuards: ['web'],
    })
    await new MasqueradeContextMiddleware().handle(unrelatedCtx, async () => {})
    assert.equal(getUnrelatedHtml(), SAMPLE_HTML)
    assert.equal(statusReads, 0)
    assert.lengthOf(unrelatedWarnings, 0)

    // Unauthenticated raw route does not read status or inject.
    const { ctx: unauthCtx, getHtml: getUnauthHtml } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
      rawAuthenticated: false,
    })
    await new MasqueradeContextMiddleware().handle(unauthCtx, async () => {})
    assert.equal(getUnauthHtml(), SAMPLE_HTML)
    assert.equal(statusReads, 0)

    // Raw JSON route never hits status either.
    const { ctx: rawJsonCtx } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
      contentType: 'application/json',
      body: '{"isMasquerading":true}',
    })
    await new MasqueradeContextMiddleware().handle(rawJsonCtx, async () => {})
    assert.equal(statusReads, 0)

    // Scope 'effective' skips raw HTML routes completely.
    f.config.bar = { scope: 'effective' }
    const { ctx: scopedCtx, getHtml: getScopedHtml } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })
    await new MasqueradeContextMiddleware().handle(scopedCtx, async () => {})
    assert.equal(getScopedHtml(), SAMPLE_HTML)
    assert.equal(statusReads, 0)
  })

  test('ignores parameterised stop routes and missing router bindings safely', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    // Parameterised pattern (/:tenant/masquerade/stop) is rejected.
    const { ctx: paramCtx, getHtml: getParamHtml } = htmlRequestContext(f, {
      stopRoutePattern: '/:tenant/masquerade/stop',
      stopRouteTokens: [[{ type: 1, val: 'tenant' }]],
    })
    await new MasqueradeContextMiddleware().handle(paramCtx, async () => {})
    assert.include(String(getParamHtml()), 'data-stop-url=""')

    // Flat AdonisJS route tokens with a dynamic segment are rejected too.
    const { ctx: flatParamCtx, getHtml: getFlatParamHtml } = htmlRequestContext(f, {
      stopRoutePattern: '/masquerade/stop',
      stopRouteTokens: [{ type: 1, val: 'tenant' }],
    })
    await new MasqueradeContextMiddleware().handle(flatParamCtx, async () => {})
    assert.include(String(getFlatParamHtml()), 'data-stop-url=""')

    // Missing router binding does not throw.
    const { ctx: noRouterCtx, getHtml: getNoRouterHtml } = htmlRequestContext(f, {
      missingRouter: true,
    })
    await new MasqueradeContextMiddleware().handle(noRouterCtx, async () => {})
    assert.include(String(getNoRouterHtml()), 'data-stop-url=""')
  })

  test('does not inject on public routes with no auth middleware', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    const { ctx, getHtml } = htmlRequestContext(f, { routeMiddleware: [] })
    await new MasqueradeContextMiddleware().handle(ctx, async () => {})
    assert.equal(getHtml(), SAMPLE_HTML)
  })

  test('falls back to built-in bar on custom render error, tolerates throwing logger, and handles raw status errors', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    // 1. Custom describeTarget that throws falls back to Account #<id> even if logger also throws.
    f.config.bar = {
      describeTarget: () => {
        throw new Error('lookup failed')
      },
    }
    const { ctx: describeCtx, getHtml: getDescribeHtml } = htmlRequestContext(f, {
      throwingLogger: true,
    })
    await new MasqueradeContextMiddleware().handle(describeCtx, async () => {})
    assert.include(String(getDescribeHtml()), 'Account #b')

    // 2. Programmatic render callback injects custom HTML (with escapeHtml), skips on empty string,
    // and falls back to the built-in bar when it throws so the warning is never silently lost.
    f.config.bar = {
      render: (data) => `<div class="custom-bar">${escapeHtml(data.targetLabel)}</div>`,
    }
    const { ctx: renderCtx, getHtml: getRenderHtml } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(renderCtx, async () => {})
    assert.include(String(getRenderHtml()), '<div class="custom-bar">Account #b</div></body>')

    f.config.bar = { render: () => '' }
    const { ctx: emptyCtx, getHtml: getEmptyHtml } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(emptyCtx, async () => {})
    assert.equal(getEmptyHtml(), SAMPLE_HTML)

    f.config.bar = {
      render: () => {
        throw new Error('render boom')
      },
    }
    const {
      ctx: failRenderCtx,
      getHtml: getFailRenderHtml,
      warnings: failRenderWarnings,
    } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(failRenderCtx, async () => {})
    assert.include(String(getFailRenderHtml()), 'Masquerading as')
    assert.include(String(getFailRenderHtml()), '<span data-masquerade-exit-label>Exit</span>')
    assert.isAbove(failRenderWarnings.length, 0)

    // 3. Raw route status failure logs warning and returns original HTML.
    f.config.bar = true
    f.store.read = async () => {
      throw new Error('store unavailable')
    }
    const {
      ctx: rawErrCtx,
      getHtml: getRawErrHtml,
      warnings: rawErrWarnings,
    } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })
    await new MasqueradeContextMiddleware().handle(rawErrCtx, async () => {})
    assert.equal(getRawErrHtml(), SAMPLE_HTML)
    assert.isAbove(rawErrWarnings.length, 0)
  })

  test('resolves target labels in priority order', async ({ assert }) => {
    const mode = {
      isMasquerading: true as const,
      targetId: 'u42',
      access: 'view' as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:15:00.000Z',
      contextToken: '1.abc',
    }
    const baseOptions = resolveBarOptions(undefined)
    assert.equal(
      await resolveTargetLabel(baseOptions, {
        targetId: 'u42',
        target: { id: 'u42', incarnation: '1', user: { email: 'a@b.test', name: 'A' } },
        mode,
        request: {},
      }),
      'A'
    )
    assert.equal(
      await resolveTargetLabel(
        resolveBarOptions({ describeTarget: async () => '  Custom Name  ' }),
        { targetId: 'u42', mode, request: {} }
      ),
      'Custom Name'
    )
    assert.equal(
      await resolveTargetLabel(resolveBarOptions({ describeTarget: () => '   ' }), {
        targetId: 'u42',
        target: { id: 'u42', incarnation: '1', user: {} },
        mode,
        request: {},
      }),
      'Account #u42'
    )
  })

  test('skips raw injection cleanly when auth.use throws', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })
    const { ctx, getHtml } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
    })
    ;(ctx as Record<string, any>).auth.use = () => {
      throw new Error('guard error')
    }
    const runtime = await (ctx as Record<string, any>).containerResolver.make('masquerade.runtime')
    await maybeInjectMasqueradeBar(ctx, runtime, { kind: 'raw', rawGuard: 'web' })
    assert.equal(getHtml(), SAMPLE_HTML)
  })
})

test('the default bar pairs host theme colors so its text stays readable', ({ assert }) => {
  // ShadCN sets --card without --ink, and its --muted is a background color.
  assert.include(DEFAULT_BAR_CSS, '--mb-fg: var(--ink, var(--card-foreground, #09090b));')
  assert.include(DEFAULT_BAR_CSS, '--mb-muted: var(--muted-foreground, var(--muted, #71717a));')
  // The literal colors apply when a theme variable does not hold a color.
  assert.match(DEFAULT_BAR_CSS, /:host \{[^}]*\n {2}color: #09090b;/)
  assert.match(
    DEFAULT_BAR_CSS,
    /background-color: #ffffff;\n {2}background-image: linear-gradient\(var\(--mb-bg\), var\(--mb-bg\)\);/
  )
})

test.group('masquerade bar client script behaviour', () => {
  function runDefaultBarScript(options: {
    now?: number
    href?: string
    expiresAt: string
    stopUrl?: string
    redirectAfterStop?: string
    csrfToken?: string
    fetchImpl?: (url: string, init: Record<string, unknown>) => Promise<unknown>
  }) {
    const countdown = { textContent: '' }
    const feedback = { textContent: '', title: '' }
    const exitLabel = { textContent: 'Exit' }
    const button = {
      disabled: false,
      textContent: 'icon and label',
      querySelector: (selector: string) =>
        selector === '[data-masquerade-exit-label]' ? exitLabel : null,
    }
    const listeners = new Map<string, (event: { preventDefault: () => void }) => Promise<void>>()
    const form = {
      tagName: 'FORM',
      matches: () => false,
      querySelector: () => button,
      addEventListener: (event: string, fn: (e: { preventDefault: () => void }) => Promise<void>) =>
        listeners.set(event, fn),
    }
    const assignedUrls: string[] = []
    let intervalCleared = false
    let intervalFn: (() => void) | undefined
    let currentNow = options.now ?? Date.now()
    const currentHref = options.href ?? 'https://app.test/orders?tab=1#details'
    const parsedCurrent = new URL(currentHref)
    const windowObj = {
      fetch: options.fetchImpl ?? (async () => ({ ok: true, status: 200, type: 'basic' })),
      location: {
        href: currentHref,
        pathname: parsedCurrent.pathname,
        search: parsedCurrent.search,
        hash: parsedCurrent.hash,
        assign: (url: string) => assignedUrls.push(url),
      },
      setInterval: (fn: () => void) => {
        intervalFn = fn
        return 1
      },
      clearInterval: () => {
        intervalCleared = true
      },
      setTimeout: () => 2,
      clearTimeout: () => {},
    }
    const root = {
      querySelector: (selector: string) => {
        if (selector === '[data-masquerade-countdown]') return countdown
        if (selector === '[data-masquerade-feedback]') return feedback
        if (selector === '[data-masquerade-stop]') return form
        return null
      },
    }
    const host = { isConnected: true }
    const state = {
      expiresAt: options.expiresAt,
      stopUrl: options.stopUrl ?? '/masquerade/stop',
      redirectAfterStop: options.redirectAfterStop,
      contextToken: '1.abc',
      csrfToken: options.csrfToken ?? 'csrf-1',
    }
    const fakeDate = {
      now: () => currentNow,
      parse: (value: string) => Date.parse(value),
    }
    const fn = runInNewContext(`(function(root, state, host){ ${DEFAULT_BAR_JS} })`, {
      window: windowObj,
      URL,
      URLSearchParams,
      AbortController,
      Date: fakeDate,
      Math,
      Number,
      String,
    }) as (r: unknown, s: unknown, h: unknown) => void
    fn(root, state, host)
    return {
      countdown,
      feedback,
      button,
      exitLabel,
      assignedUrls,
      submit: () => listeners.get('submit')?.({ preventDefault: () => {} }),
      advanceNow: (ms: number) => {
        currentNow += ms
      },
      tick: () => intervalFn?.(),
      wasIntervalCleared: () => intervalCleared,
      hasInterval: () => intervalFn !== undefined,
    }
  }

  test('countdown rounds up, clears interval on expiry and skips interval when already expired', ({
    assert,
  }) => {
    const baseNow = Date.parse('2026-01-01T00:00:00.000Z')
    const expired = runDefaultBarScript({
      now: baseNow,
      expiresAt: new Date(baseNow - 1000).toISOString(),
    })
    assert.equal(expired.countdown.textContent, 'Expired')
    assert.isFalse(expired.hasInterval())

    const active = runDefaultBarScript({
      now: baseNow,
      expiresAt: new Date(baseNow + 1500).toISOString(),
    })
    assert.equal(active.countdown.textContent, '0:02')
    assert.isTrue(active.hasInterval())
    assert.isFalse(active.wasIntervalCleared())
    active.advanceNow(2000)
    active.tick()
    assert.equal(active.countdown.textContent, 'Expired')
    assert.isTrue(active.wasIntervalCleared())
  })

  test('exit changes only the button label while it waits and restores it afterwards', async ({
    assert,
  }) => {
    const waiting: string[] = []
    const run = runDefaultBarScript({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      fetchImpl: async () => {
        waiting.push(run.exitLabel.textContent, run.button.textContent)
        return { ok: false, status: 409, type: 'basic' }
      },
    })
    await run.submit()
    assert.deepEqual(waiting, ['Exiting...', 'icon and label'])
    assert.equal(run.exitLabel.textContent, 'Exit')
    assert.equal(run.feedback.title, run.feedback.textContent)
  })

  test('exit sends urlencoded body with manual redirects, strips fragments for fresh GET and distinguishes 200, opaqueredirect, 409, 429, 503 and timeout', async ({
    assert,
  }) => {
    // 1. Confirmed 200 idle JSON redirects via GET to redirectAfterStop (or pathname+search without hash).
    let capturedUrl = ''
    let capturedInit: Record<string, unknown> = {}
    const okRun = runDefaultBarScript({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      redirectAfterStop: '/support',
      fetchImpl: async (url, init) => {
        capturedUrl = url
        capturedInit = init
        return {
          ok: true,
          status: 200,
          type: 'basic',
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ isMasquerading: false }),
        }
      },
    })
    await okRun.submit()
    assert.equal(capturedUrl, '/masquerade/stop')
    assert.equal(capturedInit.redirect, 'manual')
    assert.equal(
      (capturedInit.headers as Record<string, string>)['Content-Type'],
      'application/x-www-form-urlencoded; charset=utf-8'
    )
    assert.include(String(capturedInit.body), '_masqueradeContext=1.abc')
    assert.include(String(capturedInit.body), '_csrf=csrf-1')
    assert.deepEqual(okRun.assignedUrls, ['/support'])

    // 1b. Without redirectAfterStop on a fragment URL (/orders?tab=1#details), strips #details to force a real GET.
    const okNoRedirect = runDefaultBarScript({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        type: 'basic',
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ isMasquerading: false }),
      }),
    })
    await okNoRedirect.submit()
    assert.deepEqual(okNoRedirect.assignedUrls, ['/orders?tab=1'])

    // 1c. Unnormalised redirectAfterStop (/open orders#top from /open%20orders#details) strips hash for fresh GET.
    const percentEncodedRun = runDefaultBarScript({
      href: 'https://app.test/open%20orders#details',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      redirectAfterStop: '/open orders#top',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        type: 'basic',
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ isMasquerading: false }),
      }),
    })
    await percentEncodedRun.submit()
    assert.deepEqual(percentEncodedRun.assignedUrls, ['/open%20orders'])

    // 2. Opaque 302 redirect from form controller forces fresh GET on current pathname+search (without hash).
    const opaqueRun = runDefaultBarScript({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      redirectAfterStop: '/support',
      fetchImpl: async () => ({ ok: false, status: 0, type: 'opaqueredirect' }),
    })
    await opaqueRun.submit()
    assert.deepEqual(opaqueRun.assignedUrls, ['/orders?tab=1'])

    // 2b. Unexpected non-JSON 200 (HTML or application/jsonp) is NOT treated as a confirmed exit.
    for (const badType of ['text/html', 'application/jsonp']) {
      const unconfirmedRun = runDefaultBarScript({
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        redirectAfterStop: '/support',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          type: 'basic',
          headers: new Headers({ 'content-type': badType }),
          json: async () => ({ isMasquerading: false }),
        }),
      })
      await unconfirmedRun.submit()
      assert.deepEqual(unconfirmedRun.assignedUrls, [], badType)
      assert.include(unconfirmedRun.feedback.textContent, 'Could not confirm exit', badType)
    }

    // 3. 409 conflict MUST NOT redirect to redirectAfterStop and surfaces an alert.
    const conflictRun = runDefaultBarScript({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      redirectAfterStop: '/support',
      fetchImpl: async () => ({ ok: false, status: 409, type: 'basic' }),
    })
    await conflictRun.submit()
    assert.deepEqual(conflictRun.assignedUrls, [])
    assert.include(conflictRun.feedback.textContent, 'context changed')
    assert.isFalse(conflictRun.button.disabled)

    // 4. 429, 503 and AbortError show explicit feedback and restore button.
    for (const [label, fetchImpl, expectedText] of [
      ['429', async () => ({ ok: false, status: 429, type: 'basic' }), 'Too many exit attempts'],
      ['503', async () => ({ ok: false, status: 503, type: 'basic' }), 'Could not confirm exit'],
      [
        'timeout',
        async () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          throw err
        },
        'timed out',
      ],
    ] as const) {
      const run = runDefaultBarScript({
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        fetchImpl,
      })
      await run.submit()
      assert.deepEqual(run.assignedUrls, [], label)
      assert.include(run.feedback.textContent, expectedText, label)
      assert.isFalse(run.button.disabled, label)
    }
  })
})

test.group('masquerade bar custom file and folder source', () => {
  test('loads a single HTML file and a folder of HTML, CSS and JS with dev reload, prod caching and cache error recovery', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-bar-'))
    try {
      // Single HTML file
      const singleFile = join(dir, 'custom.html')
      await writeFile(singleFile, '<div class="single">Hi {{targetLabel}}</div>', 'utf8')
      const resolvedFile = await validateBarSource(singleFile)
      assert.equal(resolvedFile.kind, 'file')
      const fileLoader = new BarSourceLoader(resolvedFile, { cache: false })
      assert.deepEqual(await fileLoader.load(), {
        html: '<div class="single">Hi {{targetLabel}}</div>',
      })

      // Folder with bar.html, bar.css, bar.js
      const folder = join(dir, 'folder')
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'bar.html'), '<div class="f">{{targetLabel}}</div>', 'utf8')
      await writeFile(join(folder, 'bar.css'), '.f { background: hotpink; }', 'utf8')
      await writeFile(join(folder, 'bar.js'), 'host.dataset.loaded = "1";', 'utf8')

      const resolvedDir = await validateBarSource('folder', dir)
      assert.equal(resolvedDir.kind, 'directory')
      const devLoader = new BarSourceLoader(resolvedDir, { cache: false })
      const prodLoader = new BarSourceLoader(resolvedDir, { cache: true })
      const devFirst = await devLoader.load()
      const prodFirst = await prodLoader.load()
      assert.equal(devFirst.css, '.f { background: hotpink; }')
      assert.equal(prodFirst.css, '.f { background: hotpink; }')

      // Mutate CSS on disk: dev loader sees the edit, prod loader keeps cached value.
      await writeFile(join(folder, 'bar.css'), '.f { background: lime; }', 'utf8')
      const devSecond = await devLoader.load()
      const prodSecond = await prodLoader.load()
      assert.equal(devSecond.css, '.f { background: lime; }')
      assert.equal(prodSecond.css, '.f { background: hotpink; }')

      // Cache recovery after a failed production load.
      const recoverableFile = join(dir, 'recoverable.html')
      await writeFile(recoverableFile, '<div>ok</div>', 'utf8')
      const recoverableResolved = await validateBarSource(recoverableFile)
      const recoverableLoader = new BarSourceLoader(recoverableResolved, { cache: true })
      await rm(recoverableFile)
      await assert.rejects(() => recoverableLoader.load())
      await writeFile(recoverableFile, '<div>recovered</div>', 'utf8')
      const recovered = await recoverableLoader.load()
      assert.equal(recovered.html, '<div>recovered</div>')

      // Folder using index.html + style.css + script.js fallback names.
      const altFolder = join(dir, 'alt')
      await mkdir(altFolder, { recursive: true })
      await writeFile(join(altFolder, 'index.html'), '<section>{{targetId}}</section>', 'utf8')
      await writeFile(join(altFolder, 'style.css'), 'section { color: white; }', 'utf8')
      await writeFile(join(altFolder, 'script.js'), 'void state;', 'utf8')
      const altResolved = await validateBarSource(altFolder)
      const altAssets = await new BarSourceLoader(altResolved, { cache: false }).load()
      assert.equal(altAssets.html, '<section>{{targetId}}</section>')
      assert.equal(altAssets.css, 'section { color: white; }')
      assert.equal(altAssets.js, 'void state;')

      // Inject end-to-end through middleware using runtime[barSourceLoader].
      const f = fixture()
      f.config.bar = { source: folder, shadowDom: false }
      const service = await f.create()
      const idle = await service.status({})
      await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })
      const { ctx, getHtml } = htmlRequestContext(f)
      const originalMake = (ctx as Record<string, any>).containerResolver.make
      ;(ctx as Record<string, any>).containerResolver.make = async (binding: unknown) => {
        const result = (await originalMake(binding)) as Record<PropertyKey, unknown>
        if (binding === 'masquerade.runtime') result[barSourceLoader] = devLoader
        return result
      }
      await new MasqueradeContextMiddleware().handle(ctx, async () => {})
      const rendered = String(getHtml())
      assert.include(rendered, '<style>.f { background: lime; }</style>')
      assert.include(rendered, '<div class="f">Account #b</div>')
      assert.include(rendered, 'host.dataset.loaded = "1";')
      // Emptying bar.html after boot rejects load() so middleware falls back to built-in bar.
      await writeFile(join(folder, 'bar.html'), '   ', 'utf8')
      await assert.rejects(() => devLoader.load(), 'Invalid masquerade configuration: bar.source')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('rejects missing, empty or unreadable bar.source at validation and provider boot, and boots cleanly with valid source or enabled: false', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-bar-invalid-'))
    try {
      assert.equal(resolveBarSourcePath('/abs/path.html', dir), '/abs/path.html')
      assert.equal(resolveBarSourcePath('rel/bar', dir), join(dir, 'rel/bar'))

      await assert.rejects(
        () => validateBarSource(join(dir, 'missing')),
        'Invalid masquerade configuration: bar.source'
      )
      await assert.rejects(
        () => validateBarSource(dir),
        'Invalid masquerade configuration: bar.source'
      )

      // Empty HTML file fails boot validation.
      const emptyFile = join(dir, 'empty.html')
      await writeFile(emptyFile, '   \n  ', 'utf8')
      await assert.rejects(
        () => validateBarSource(emptyFile),
        'Invalid masquerade configuration: bar.source'
      )

      // Unreadable file, unreadable CSS/JS in folder fail validation (skipped if running as root).
      if (process.getuid?.() !== 0) {
        const unreadable = join(dir, 'unreadable.html')
        await writeFile(unreadable, '<div>secret</div>', 'utf8')
        await chmod(unreadable, 0o000)
        const unreadableDir = join(dir, 'unreadable-dir')
        await mkdir(unreadableDir, { recursive: true })
        await writeFile(join(unreadableDir, 'bar.html'), '<div>ok</div>', 'utf8')
        const unreadableCss = join(unreadableDir, 'bar.css')
        await writeFile(unreadableCss, '.a{}', 'utf8')
        await chmod(unreadableCss, 0o000)
        try {
          await assert.rejects(
            () => validateBarSource(unreadable),
            'Invalid masquerade configuration: bar.source'
          )
          await assert.rejects(
            () => validateBarSource(unreadableDir),
            'Invalid masquerade configuration: bar.source'
          )
        } finally {
          await chmod(unreadable, 0o600)
          await chmod(unreadableCss, 0o600)
        }
      }

      // Provider boot fails fast when configured bar.source does not exist.
      const booted = await nativeRuntimeFixture({
        bar: { source: join(dir, 'does-not-exist') },
      })
      try {
        await assert.rejects(
          () => booted.app.boot(),
          'Invalid masquerade configuration: bar.source'
        )
        assert.equal(booted.storeCreations(), 0)
      } finally {
        await booted.app.terminate()
      }

      // Provider boot skips source validation when bar.enabled is false.
      const disabledBooted = await nativeRuntimeFixture({
        bar: { enabled: false, source: join(dir, 'does-not-exist') },
      })
      try {
        await disabledBooted.app.boot()
        assert.equal(disabledBooted.storeCreations(), 0)
      } finally {
        await disabledBooted.app.terminate()
      }

      // Provider boot succeeds and binds the runtime bar loader + raw adapter check when valid.
      const validFile = join(dir, 'valid.html')
      await writeFile(validFile, '<div>{{targetLabel}}</div>', 'utf8')
      const sql = await sqlFixture()
      const validBooted = await nativeRuntimeFixture({
        store: sql.store,
        bar: { source: validFile },
      })
      try {
        await validBooted.app.boot()
        const runtime = (await validBooted.app.container.make(
          'masquerade.runtime'
        )) as unknown as Record<PropertyKey, unknown>
        assert.isDefined(runtime[barSourceLoader])
        const hasRaw = runtime[hasMasqueradeRawAdapter] as (guard: string) => boolean
        assert.isTrue(hasRaw.call(runtime, 'web'))
        assert.isFalse(hasRaw.call(runtime, 'members'))
      } finally {
        await validBooted.app.terminate()
        await sql.cleanup()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
