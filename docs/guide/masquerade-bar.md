# Masquerade bar

When a masquerade mode is active, `MasqueradeContextMiddleware` automatically injects a floating
single-line dock with a red glow pinned to the bottom of authenticated HTML pages, sitting over the
page content. It highlights who you are masquerading as, shows the access level and (on viewports
wider than `640px`) the expiry countdown, and renders an **Exit** button with a log-out icon
whenever a non-parameterised `POST` route named `masquerade.stop` is discovered or `bar.stopUrl` is
configured. On viewports `780px` and narrower, the `"Masquerading as "` prefix and divider hide; at
`640px` and narrower, the countdown hides and secondary labels compact (`Operator`, `No stop`) so
the target identity, access badge and **Exit** button stay visible on one line.

![Floating default masquerade dock with a red glow pinned to the bottom of an authenticated customer dashboard showing the target user, access level, expiry countdown and Exit button.](../assets/masquerade-bar/default_bar.png)

_Default automatic bar on an effective customer page. Long target labels truncate with an ellipsis
so the dock stays on one line and the **Exit** button never wraps._

![Default masquerade dock with a red glow on a raw operator page showing the Operator page badge alongside the target identifier, access level, countdown and Exit button.](../assets/masquerade-bar/default_bar_operator.png)

_On authenticated raw operator pages (`scope: 'authenticated'`), the bar adds an **Operator page**
badge so raw routes remain distinct from effective customer pages._

The default dock is designed to be genuinely useful out of the box—inheriting CSS custom properties
(`--card`, `--card-foreground`, `--paper`, `--ink`, `--ink-2`, `--muted-foreground`, `--muted`, `--line-2`, `--btn`, `--btn-fg`, `--sans`,
`--mono`, `--masquerade-border`, `--masquerade-glow`, `--masquerade-accent`,
`--masquerade-edit-bg`, `--masquerade-edit-fg`, `--masquerade-edit-border`) across the Shadow DOM
boundary so it adapts to your light and dark theme automatically—while keeping a red glow so an
operator can never forget a masquerade is active. A theme that sets `--card` must also set `--ink` or
`--card-foreground` to a color that is readable on it. When `--card` holds bare color channels
instead of a color, such as `0 0% 100%`, the dock stays white with dark text.
Non-HTML responses (JSON APIs, redirects, streams, downloads, `205`/`206` range responses, `HEAD`
requests, `X-Inertia` XHR visits, and `HX-Request` partials), public/unauthenticated routes,
unrelated auth guards without a Masquerade adapter, and routes with ambiguous multi-guard selection
are left untouched.

## Default behaviour

Out of the box, no extra middleware or layout changes are required:

- **Enabled by default** on single-guard authenticated HTML responses (`scope: 'authenticated'`),
  covering both effective routes (reusing the admitted snapshot with no extra store reads) and
  authenticated raw routes managed by Masquerade (reading read-only `status(ctx)` and displaying an
  **Operator page** badge so raw routes remain distinct from effective customer pages).
- **Pinned to the bottom** (`position: 'bottom'`) at maximum `z-index` (`2147483647`) inside a
  custom `<adonisjs-masquerade-bar>` element using Declarative Shadow DOM (`shadowDom: true`), so
  host CSS resets and generic `div` selectors cannot break it and its styles cannot leak into the
  application. Note that native browser top-layer elements such as `<dialog>` via `showModal()` or
  fullscreen elements still render above fixed `z-index` layers.
- **Exit button** auto-discovers a non-parameterised `POST` route named `masquerade.stop`, embeds
  the active `_masqueradeContext` and Shield `_csrf` token, and submits via `fetch` using
  `application/x-www-form-urlencoded` and `redirect: 'manual'` so it works against both
  `MasqueradeController` (JSON) and `MasqueradeFormController` (HTML form). Context conflicts
  (`409`), rate limits (`429`), service failures (`503`), and timeouts surface inline alerts instead
  of falsely redirecting.
- **Cache safety**: whenever the bar is injected, Masquerade reasserts
  `Cache-Control: private, no-store`, sets `Vary: Accept, X-Masquerade-Context`, and strips stale
  `Content-Length`, `ETag`, `Content-MD5`, and `Digest` headers.
- **CSP nonce aware**: when `@adonisjs/shield` sets `ctx.response.nonce`, injected `<style>` and
  `<script>` tags automatically carry that nonce. Ensure your Shield CSP includes `'@nonce'` in
  both `scriptSrc` and `styleSrc`.

## Turn it off (and Inertia / SPA apps)

Disable automatic injection in `config/masquerade.ts` when an application renders its own
framework-native banner or serves only API responses:

```ts
export default defineConfig({
  // ...
  bar: false,
})
```

> **Inertia and HTMX (`hx-boost`) note:** Because the automatic bar is injected into full HTML
> document responses only, client-side XHR transitions (starting, stopping, or logging out without
> a full page reload) will not add or remove an injected bar automatically. For Inertia apps, either
> perform full document navigations on start/stop/logout (which also clears encrypted history) or
> set `bar: false` and render a framework-native banner from shared props. Passing `--banner` to
> `node ace configure` writes `bar: false` on a fresh install (or with `--force`); existing
> installations that keep their current `config/masquerade.ts` must add `bar: false` explicitly to
> avoid duplicate banners.

## Customise options

Configure `bar` in `config/masquerade.ts` to adjust placement, target labelling, stop routing or
route scope:

```ts
export default defineConfig({
  // ...
  bar: {
    enabled: true,
    position: 'bottom', // 'bottom' | 'top'
    scope: 'authenticated', // 'authenticated' | 'effective'
    shadowDom: true, // set false to style with your application's CSS/Tailwind
    stopUrl: '/masquerade/stop', // optional: auto-discovered from 'masquerade.stop'
    redirectAfterStop: '/', // optional: navigates to current URL via GET when omitted
    describeTarget: ({ target, targetId }) =>
      target?.user.fullName || target?.user.email || `Account #${targetId}`,
  },
})
```

On effective routes, `describeTarget` receives `target` and `actor` from the admitted request. On
raw routes (`scope: 'authenticated'`), `target` and `actor` are `undefined` because raw routes never
inspect the target account; when `describeTarget` is omitted, the bar checks conventional display
fields (`fullName`, `name`, `displayName`, `username`, `email`) on `target?.user` and falls back to
`Account #<targetId>`.

## Point to your own HTML, CSS and JS

Use `bar.source` to point Masquerade at either a single HTML file or a folder containing plain
HTML, CSS and JS files—no bundler or template engine is required.

To start from a working copy of the default bar, eject it into your project:

```sh
node ace masquerade:eject-bar
# Or choose a custom folder:
node ace masquerade:eject-bar --dir=resources/my-masquerade-bar
```

The destination must stay inside the application, including when a parent directory is a
symbolic link. The command refuses to overwrite linked bar files even with `--force`.

Then point `config/masquerade.ts` at that folder (or a single `.html` file):

```ts
export default defineConfig({
  // ...
  bar: {
    source: 'resources/masquerade-bar',
    // Or a single self-contained file:
    // source: 'resources/views/masquerade-bar.html',
  },
})
```

### Production builds (`adonisrc.ts`)

Because `bar.source` is validated at application boot, copy custom bar assets into production builds
by adding a `metaFiles` entry in `adonisrc.ts`:

```ts
metaFiles: [
  {
    pattern: 'resources/masquerade-bar/**',
    reloadServer: false,
  },
]
```

### Folder convention

When `bar.source` points at a directory, Masquerade loads:

- **HTML (required, non-empty)**: `bar.html` (or `index.html`)
- **CSS (optional)**: `bar.css` (or `style.css`)
- **JS (optional)**: `bar.js` (or `script.js`)

Supplying `bar.source` replaces the default HTML, CSS and JS completely. If you omit `bar.js`, no
client-side fetch interception or countdown script runs; a standard `<form method="post">` still
works when pointed at a form-handling stop route. If a custom source fails to read at request time,
Masquerade logs a warning and falls back to the built-in bar so the active warning is not silently
lost.

The configured path and file readability are validated at application boot so a missing file or
empty directory fails fast. Assets are cached in memory in production and re-read on change in
development.

### Placeholders and client state

Allowlisted `{{placeholder}}` tokens in HTML are automatically HTML-escaped (missing optional values
render as empty strings):

- `{{targetLabel}}`, `{{targetId}}`, `{{actorId}}` (`""` on raw routes)
- `{{access}}` (`view` or `edit`), `{{accessLabel}}` (`View only` or `Can edit`)
- `{{routeKind}}` (`effective` or `raw`)
- `{{startedAt}}`, `{{expiresAt}}`
- `{{contextToken}}`, `{{csrfToken}}`
- `{{stopUrl}}`, `{{redirectAfterStop}}`, `{{position}}`, `{{nonce}}`

Custom `bar.js` runs as a **classic inline script** (not an ES module, so `import` and top-level
`await` are not supported) inside a scoped function with `(root, state, host)`, where:

- `root` is the shadow root (or the wrapper element when `shadowDom: false`);
- `state` is the parsed JSON object from `<script type="application/json" data-masquerade-state>`
  (excluding `nonce`);
- `host` is the `<adonisjs-masquerade-bar id="adonisjs-masquerade-bar" data-masquerade-bar>`
  wrapper element.

## Programmatic renderer

For full control in TypeScript, supply `bar.render` instead of `bar.source` (the two options are
mutually exclusive). Every field on `data` is a **raw, unescaped string**—always HTML-escape
untrusted values such as `data.targetLabel` using `escapeHtml` from
`@kevinjohn/adonisjs-masquerade/http`:

```ts
import { escapeHtml } from '@kevinjohn/adonisjs-masquerade/http'

export default defineConfig({
  // ...
  bar: {
    render: (data) =>
      `<div class="support-bar">Viewing ${escapeHtml(data.targetLabel)} (${escapeHtml(data.accessLabel)})</div>`,
  },
})
```

Returning an empty string intentionally skips injection for that request; throwing an error logs a
warning and falls back to the built-in bar.
