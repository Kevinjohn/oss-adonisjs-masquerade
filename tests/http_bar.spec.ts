import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '../index.ts'
import MasqueradeContextMiddleware from '../src/http/context_middleware.ts'
import {
  injectBeforeBodyClose,
  maybeInjectMasqueradeBar,
  readInjectableHtmlBody,
  resolveBarOptions,
  resolveTargetLabel,
} from '../src/http/bar/inject.ts'
import {
  escapeHtml,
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
    routeMiddleware?: unknown[]
    defaultGuard?: string
    rawAuthenticated?: boolean
    isPending?: boolean
    hasStream?: boolean
    hasFileToStream?: boolean
    jsonpCallback?: string
    generateEtag?: boolean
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
  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      responseHeaders.set(key.toLowerCase(), Array.isArray(value) ? value[0]! : value)
    }
  }
  const rawHeaders = new Map<string, unknown>(responseHeaders)
  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      rawHeaders.set(key.toLowerCase(), value)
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
      return {
        find: (name: string, _domain: unknown, method: string) =>
          name === 'masquerade.stop' && method === 'POST' && options.stopRoutePattern
            ? { pattern: options.stopRoutePattern }
            : null,
      }
    }
    return originalMake(binding)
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
    ['stopUrlCrLf', { stopUrl: '/stop\r\nX-Test: 1' }, 'bar.stopUrl'],
    ['redirectAfterStop', { redirectAfterStop: 'javascript:alert(1)' }, 'bar.redirectAfterStop'],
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

test.group('masquerade bar rendering and escaping', () => {
  test('escapes HTML, JSON state, style tags and script tags safely', ({ assert }) => {
    assert.equal(escapeHtml(`<&"'>`), '&lt;&amp;&quot;&#39;&gt;')
    assert.equal(
      escapeJsonForScript({ x: '</script>&\u2028\u2029' }),
      '{"x":"\\u003c/script\\u003e\\u0026\\u2028\\u2029"}'
    )
    const rendered = interpolateBarHtml(
      '<span>{{targetLabel}} {{missing}} {{unknownPlaceholder}}</span>',
      {
        targetId: 't1',
        targetLabel: '<img src=x onerror=alert(1)>',
        access: 'view',
        accessLabel: 'View only',
        startedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:15:00.000Z',
        contextToken: '1.abc',
        position: 'bottom',
      }
    )
    assert.include(rendered, '&lt;img src=x onerror=alert(1)&gt;')
    assert.include(rendered, '{{unknownPlaceholder}}')
    assert.include(rendered, '{{missing}}')

    const fragment = renderBarFragment(
      {
        html: '<p>{{targetLabel}}</p>',
        css: 'body { content: "</style>"; }',
        js: 'console.log("</script>");',
      },
      {
        targetId: 't1',
        targetLabel: '</script><script>evil()</script>',
        actorId: 'a',
        access: 'edit',
        accessLabel: 'Can edit',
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
    assert.include(fragment, '<template shadowrootmode="open">')
    assert.include(fragment, '<style nonce="nonce-xyz">')
    assert.include(fragment, '<script nonce="nonce-xyz">')
    assert.include(fragment, '<\\/style>')
    assert.include(fragment, '<\\/script>')
    assert.notInclude(fragment, '<script>evil()</script>')
    assert.include(fragment, '\\u003c/script\\u003e')
    assert.include(fragment, 'data-position="top"')
  })

  test('renders inline markup without shadow DOM when shadowDom is false', ({ assert }) => {
    const fragment = renderBarFragment(
      { html: '<p>{{targetLabel}}</p>', css: '.x { color: red; }' },
      {
        targetId: 't1',
        targetLabel: 'Customer',
        access: 'view',
        accessLabel: 'View only',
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

  test('injects before the last closing body tag and leaves non-body strings untouched', ({
    assert,
  }) => {
    const html = '<html><body><script>const x = "</body>";</script><p>ok</p></BODY></html>'
    const injected = injectBeforeBodyClose(html, '<div id="bar"></div>')
    assert.equal(
      injected,
      '<html><body><script>const x = "</body>";</script><p>ok</p><div id="bar"></div></BODY></html>'
    )
    assert.equal(
      injectBeforeBodyClose('<div>fragment</div>', '<div id="bar"></div>'),
      '<div>fragment</div>'
    )
  })
})

test.group('masquerade bar HTML injection middleware', () => {
  test('injects default bottom red bar on active effective HTML responses with CSRF, nonce and stop URL', async ({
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
      headers: { 'content-length': '999' },
      generateEtag: true,
    })

    await new MasqueradeContextMiddleware().handle(ctx, async () => {})

    const output = String(getHtml())
    assert.include(output, 'id="adonisjs-masquerade-bar"')
    assert.include(output, 'data-position="bottom"')
    assert.include(output, 'bottom: 0;')
    assert.include(output, 'z-index: 2147483647;')
    assert.include(output, '#e11d1d')
    assert.include(output, 'MASQUERADE ACTIVE')
    assert.include(output, 'Alice Customer')
    assert.include(output, 'Can edit')
    assert.include(output, 'action="/masquerade/stop"')
    assert.include(output, 'value="csrf-token-value"')
    assert.include(output, 'nonce="csp-nonce-value"')
    assert.include(output, 'Exit masquerade')
    assert.isTrue(output.endsWith('</body></html>'))
    assert.isUndefined(responseState.headers.get('content-length'))
    assert.isTrue(getGenerateEtag())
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

  test('skips non-HTML, partial, streamed, redirect, download and HEAD responses', async ({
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
      { name: 'notModified', options: { status: 304 } },
      { name: 'informational', options: { status: 102 } },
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

  test('injects on authenticated raw HTML routes by default and respects scope: effective', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    // Authenticated raw HTML route receives the bar using read-only status.
    const { ctx: rawCtx, getHtml: getRawHtml } = htmlRequestContext(f, {
      routeMiddleware: [{ name: 'auth', args: [{ guards: ['web'] }] }],
      stopRoutePattern: '/masquerade/stop',
    })
    await new MasqueradeContextMiddleware().handle(rawCtx, async () => {})
    assert.include(String(getRawHtml()), 'id="adonisjs-masquerade-bar"')
    assert.include(String(getRawHtml()), 'Account #b')

    // Unauthenticated raw route does not read status or inject.
    let statusReads = 0
    const originalRead = f.store.read.bind(f.store)
    f.store.read = async (owner) => {
      statusReads++
      return originalRead(owner)
    }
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

  test('does not inject on public routes with no auth middleware', async ({ assert }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    const { ctx, getHtml } = htmlRequestContext(f, { routeMiddleware: [] })
    await new MasqueradeContextMiddleware().handle(ctx, async () => {})
    assert.equal(getHtml(), SAMPLE_HTML)
  })

  test('handles raw status error, describeTarget error and custom render callback gracefully', async ({
    assert,
  }) => {
    const f = fixture()
    const service = await f.create()
    const idle = await service.status({})
    await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })

    // 1. Custom describeTarget that throws falls back to Account #<id> with a warning.
    f.config.bar = {
      describeTarget: () => {
        throw new Error('lookup failed')
      },
    }
    const {
      ctx: describeCtx,
      getHtml: getDescribeHtml,
      warnings: describeWarnings,
    } = htmlRequestContext(f)
    await new MasqueradeContextMiddleware().handle(describeCtx, async () => {})
    assert.include(String(getDescribeHtml()), 'Account #b')
    assert.isAbove(describeWarnings.length, 0)

    // 2. Programmatic render callback injects custom HTML, skips on empty string and warns on throw.
    f.config.bar = {
      render: (data) => `<div class="custom-bar">${data.targetLabel}</div>`,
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
    assert.equal(getFailRenderHtml(), SAMPLE_HTML)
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

  test('falls back safely when auth.use throws on a raw route or router binding is missing', async ({
    assert,
  }) => {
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

test.group('masquerade bar custom file and folder source', () => {
  test('loads a single HTML file and a folder of HTML, CSS and JS with dev reload and prod caching', async ({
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
      await mkdtemp(join(tmpdir(), 'masquerade-bar-check-')).then((d) => rm(d, { recursive: true }))
      const { mkdir } = await import('node:fs/promises')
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

      // Inject end-to-end through middleware using bar.source.
      const f = fixture()
      f.config.bar = { source: folder, shadowDom: false }
      const service = await f.create()
      const idle = await service.status({})
      await service.start({}, { targetId: 'b', expectedContext: idle.contextToken })
      const { ctx, getHtml } = htmlRequestContext(f)
      await new MasqueradeContextMiddleware().handle(ctx, async () => {})
      const rendered = String(getHtml())
      assert.include(rendered, '<style>.f { background: lime; }</style>')
      assert.include(rendered, '<div class="f">Account #b</div>')
      assert.include(rendered, 'host.dataset.loaded = "1";')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('rejects missing bar.source path and empty directories at validation and provider boot', async ({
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

      // Provider boot succeeds when bar.source is a valid file.
      const validFile = join(dir, 'valid.html')
      await writeFile(validFile, '<div>{{targetLabel}}</div>', 'utf8')
      const validBooted = await nativeRuntimeFixture({
        bar: { source: validFile },
      })
      try {
        await validBooted.app.boot()
        assert.equal(validBooted.storeCreations(), 0)
      } finally {
        await validBooted.app.terminate()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
