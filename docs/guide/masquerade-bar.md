# Masquerade bar

When a masquerade mode is active, `MasqueradeContextMiddleware` automatically injects a bright red
bar pinned to the bottom of authenticated HTML pages, sitting over everything else on screen. It
highlights who you are masquerading as, shows the access level and expiry countdown, and renders an
**Exit masquerade** button.

The bar is intentionally loud and unsubtle so an operator can never forget a masquerade is active.
Non-HTML responses (JSON APIs, redirects, streams, downloads, `HEAD` requests, `X-Inertia` XHR
visits, and `HX-Request` partials) and unauthenticated or public routes are left untouched.

## Default behaviour

Out of the box, no extra middleware or layout changes are required:

- **Enabled by default** on authenticated HTML responses (`scope: 'authenticated'`), covering both
  effective routes (reusing the admitted snapshot with no extra store reads) and authenticated raw
  routes (reading read-only `status(ctx)`).
- **Pinned to the bottom** (`position: 'bottom'`) at maximum `z-index` (`2147483647`) inside
  Declarative Shadow DOM (`shadowDom: true`), so host CSS resets cannot break it and its bright red
  styles cannot leak into the application.
- **Exit button** auto-discovers the `POST` route named `masquerade.stop`, embeds the active
  `_masqueradeContext` and Shield `_csrf` token, and progressively enhances submission via `fetch`
  so it works against both the JSON `MasqueradeController` and `MasqueradeFormController`.
- **CSP nonce aware**: when `@adonisjs/shield` sets `ctx.response.nonce`, the injected `<style>`
  and `<script>` tags carry that nonce automatically.

## Turn it off

Disable automatic injection in `config/masquerade.ts` when an application renders its own
framework-native banner (for example in React, Vue or Edge) or serves only API responses:

```ts
export default defineConfig({
  // ...
  bar: false,
})
```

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
    redirectAfterStop: '/', // optional: reloads the current page when omitted
    describeTarget: ({ target, targetId }) =>
      target?.user.fullName || target?.user.email || `Account #${targetId}`,
  },
})
```

When `describeTarget` is omitted, the bar checks conventional display fields (`fullName`, `name`,
`displayName`, `username`, `email`) on the effective target user and falls back to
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

### Folder convention

When `bar.source` points at a directory, Masquerade loads:

- **HTML (required)**: `bar.html` (or `index.html`)
- **CSS (optional)**: `bar.css` (or `style.css`)
- **JS (optional)**: `bar.js` (or `script.js`)

The configured path is validated at application boot so a missing file or empty directory fails
fast. Assets are cached in memory in production and re-read on change in development.

### Placeholders and client state

Allowlisted `{{placeholder}}` tokens in HTML are automatically HTML-escaped:

- `{{targetLabel}}`, `{{targetId}}`, `{{actorId}}`
- `{{access}}` (`view` or `edit`), `{{accessLabel}}` (`View only` or `Can edit`)
- `{{startedAt}}`, `{{expiresAt}}`
- `{{contextToken}}`, `{{csrfToken}}`
- `{{stopUrl}}`, `{{redirectAfterStop}}`, `{{position}}`

Custom `bar.js` runs inside a scoped function with `(root, state, host)`, where:

- `root` is the shadow root (or the wrapper element when `shadowDom: false`);
- `state` is the parsed JSON object from `<script type="application/json" data-masquerade-state>`;
- `host` is the `<div id="adonisjs-masquerade-bar" data-masquerade-bar>` wrapper element.

## Programmatic renderer

For full control in TypeScript, supply `bar.render` instead of `bar.source` (the two options are
mutually exclusive):

```ts
export default defineConfig({
  // ...
  bar: {
    render: (data) => `<div class="support-bar">Viewing ${data.targetLabel}</div>`,
  },
})
```
