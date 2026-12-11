# US-CONTEXT-02 — Show mode status and the context field in Edge views

As an application developer rendering Edge pages, I want the current mode status and a hidden context field available to my views so that a banner can show the active support mode and a form can submit the context token it was rendered under.

**Status:** Current; source-reviewed helper. The `--banner` scaffold is optional.
**Access:** Host controller or middleware that runs on a route whose handler renders an Edge view; the route may use the effective or a raw guard.
**Entry:** Call `await masqueradeEdge.share(ctx)` from `@kevinjohn/adonisjs-masquerade/http` before rendering, or generate the status middleware and banner with `node ace configure @kevinjohn/adonisjs-masquerade --banner` (see US-SETUP-01).
**Documentation:** [Context tokens and browser clients](../../docs/guide/security.md#context-tokens-and-browser-clients), [Edge forms](../../docs/recipes/routes-and-forms.md#edge).
**Source:** [masqueradeEdge and contextField](../../src/http/edge.ts), [status middleware stub](../../stubs/app/middleware/share_masquerade_status_middleware.stub), [banner stub](../../stubs/resources/views/components/masquerade/banner.stub).
**Coverage:** [Edge helper tests](../../tests/http_edge.spec.ts).

## Acceptance criteria

- `masqueradeEdge.share(ctx)` shares two Edge values: `masquerade` (the safe `ModeView`) and `masqueradeContextField()`, which renders `<input type="hidden" name="_masqueradeContext" value="...">` with the token HTML-escaped. It returns the `ModeView`.
- On an effective-guard route it shares the request's memoised admission, so the view cannot show a mode newer than the one the handler ran under. On any other route it shares read-only status; it does not admit, invalidate or apply `canUseRequest`. An expired raw status is presented as idle with the persisted context token; it does not clear the row.
- When the context has no Edge `view`, the call still returns the mode and shares nothing.
- The hidden field carries the context token only. Cookie-authenticated forms still need Shield's `csrfField()` alongside it.
- The `--banner` scaffold calls `shareEffective`: on authenticated effective routes it shares both Edge values and shares `masquerade` with Inertia. On raw routes or native unauthorised admission it shares nothing and continues. An active banner shows target ID, access and the fixed deadline. It only renders **Stop masquerade** when a POST route named `masquerade.stop` exists. Its form reads `masquerade.contextToken` directly.

## User flow

```mermaid
flowchart TD
    A{"Setup?"} -->|masqueradeEdge before rendering| B["Page renders with masquerade and masqueradeContextField"]
    A -->|Generated banner middleware| H["Page renders with shared effective mode"]
    B --> F["Form includes masqueradeContextField and csrfField"]
    H --> C{"Mode active?"}
    C -->|Yes| A2{"Named POST stop route available?"}
    A2 -->|Yes| D["Stop masquerade form includes CSRF and the current context"]
    A2 -->|No| R["Read target, access and deadline without a stop form"]
    C -->|No| E["No banner"]
    F --> G["Submit sends the token the page was rendered with"]
    D --> G
```

## Code flow

Scope: the `masqueradeEdge` helper and the generated status middleware; form handling is covered by US-CONTEXT-01.

```mermaid
flowchart TD
    A["masqueradeEdge.share(ctx)"] --> B["resolveRuntime(ctx)"]
    B --> C{"runtime.selectGuard(ctx).kind is effective?"}
    C -->|Yes| D["runtime.admit(ctx) and use admitted.view"]
    C -->|No| E["runtime.service.status(ctx)"]
    D --> P["Set private no-store and Vary headers"]
    E --> P
    P --> F["ctx.view?.share masquerade and masqueradeContextField"]
    F --> G["Return ModeView"]
    H["ShareMasqueradeStatusMiddleware.handle"] --> I["masqueradeEdge.shareEffective(ctx)"]
    I -->|Raw route or native unauthorised| J["next() without sharing"]
    I -->|Effective admission succeeds| K["Share the mode with stopUrl, when masquerade.stop exists, with Edge and Inertia"]
    K --> J
    B -->|Runtime resolution failure| X["Propagate failure; no newly shared state"]
    D -->|Admission failure| X
    E -->|Authentication, ability or store failure| X
    I -->|Other admission failure| X
```

**Code references:** [Edge helpers](../../src/http/edge.ts), [status middleware stub](../../stubs/app/middleware/share_masquerade_status_middleware.stub), [banner stub](../../stubs/resources/views/components/masquerade/banner.stub), [banner option in configure](../../configure.ts), [security guide](../../docs/guide/security.md#context-tokens-and-browser-clients).
