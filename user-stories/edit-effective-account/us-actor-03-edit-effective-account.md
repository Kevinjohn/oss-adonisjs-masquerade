# US-ACTOR-03 — Make an allowed mutation during support

As a support actor, I want to make a customer-owned mutation only when I start an editable mode and the route opts in so that ordinary customer authorisation remains in force.

**Status:** Current; source-reviewed admission and route-marker behaviour.
**Access:** Active mode with `access: edit`, host `canEdit` returning literal `true`, an `allowMutation()` route marker, and the target account's normal permission.
**Entry:** Unsafe business route marked with `allowMutation()` and authenticated through the effective guard.
**Documentation:** [Use the effective customer identity](../../docs/guide/usage.md#use-the-effective-customer-identity), [view-only and edit policy](../../docs/guide/security.md#actor-target-and-scope).
**Source:** [route marker](../../src/integration/route_markers.ts), [request middleware](../../src/http/context_middleware.ts), [service admission](../../src/service.ts).
**Coverage:** [Context middleware tests](../../tests/http_context_middleware.spec.ts), [edit-mode tests](../../tests/core_authorization.spec.ts).

## Acceptance criteria

- View is selected explicitly or is the omitted `access` default; an edit request without approval is refused. An edit start requires `canEdit({ actor, target, request })` to return exactly `true` and also passes `reason` if supplied. Ordinary admission rechecks `canEdit({ actor, target })` for active edit mode.
- For an active mode, `MasqueradeContextMiddleware` rejects sensitive routes for every HTTP method. On other unsafe requests it rejects access other than `edit` or a missing `allowMutation()` marker.
- `allowMutation()` only marks a route; it does not grant target-side permission. The handler's ordinary Bouncer or authorisation check must still allow the effective target.
- The middleware and effective guard share a request snapshot. A host that needs to recheck the mode just before a database write can [guard the edit in the write transaction](us-edit-01-guard-edit-in-transaction.md).
- Sensitive routes remain blocked even when a route also has `allowMutation()`. `GET`, `HEAD` and `OPTIONS` are safe; all other methods are unsafe. Function markers and inherited group markers are recognised. The named alternative requires registration as `masquerade` and `{ marker: 'sensitive' }` or `{ marker: 'allowMutation' }`; the named middleware fails at request time if its specific marker is absent from the matched route metadata. Marker middleware itself grants no permission and persists nothing.

## User flow

```mermaid
flowchart TD
    A["Actor requests an edit mode"] --> B{"Does host policy allow edit?"}
    B -->|No| C["Requested edit is refused; no downgrade occurs"]
    B -->|Yes| D["Actor submits an unsafe customer action with current context"]
    D --> I{"Fresh admission and the configured context check allow this submission?"}
    I -->|No| F["Action is refused"]
    I -->|Yes| E{"Route allows mutation and is not sensitive?"}
    E -->|No| F
    E -->|Yes| G{"Target's normal permission allows it?"}
    G -->|No| F
    G -->|Yes| J{"Host opted in to rechecking the mode in the write transaction?"}
    J -->|No| H["Customer-owned mutation completes"]
    J -->|Yes| K{"Write-time check passes?"}
    K -->|No| F
    K -->|Yes| H
```

## Code flow

Scope: route policy middleware through the handoff to effective authentication and the host handler. [US-EDIT-01](us-edit-01-guard-edit-in-transaction.md#code-flow) covers the optional check inside the host write transaction.

```mermaid
flowchart TD
    A["MasqueradeContextMiddleware.handle(ctx, next)"] --> A1{"Route has guards or named Auth?"}
    A1 -->|No| V["next() to the route's configured middleware"]
    A1 -->|Yes| A2["Set no-store headers; resolve runtime and call runtime.selectGuard(ctx)"]
    A2 -->|Selection refuses incompatible or invalid wiring| Z0["Propagate guard-selection refusal before admission"]
    A2 -->|Non-effective selection| V
    A2 -->|Effective selection| B["runtime.admit(ctx)"]
    B --> C{"Admission succeeds, including canEdit recheck for active edit?"}
    C -->|Native unauthorised| K["next() hands off to named Auth"]
    C -->|Other failure| Z["Propagate admission refusal"]
    C -->|Yes| D["Check context for unsafe requests or supplied header under configured enforcement"]
    D --> X{"Context accepted or report mode?"}
    X -->|No| Y["Throw context error"]
    X -->|Yes| E{"Active mode and routeMarkers(ctx) is sensitive?"}
    E -->|Yes, any method| F["Throw E_MASQUERADE_ACTION_BLOCKED"]
    E -->|No| G{"Active mode and unsafe method?"}
    G -->|No| H["Mark context enforced; next() to effective authentication and host handler"]
    G -->|Yes| I{"Edit access and allowMutation marker?"}
    I -->|No, view access| F1["Throw E_MASQUERADE_ACTION_BLOCKED with view_only"]
    I -->|No, edit without marker| F2["Throw E_MASQUERADE_ACTION_BLOCKED with mutation_not_allowed"]
    I -->|Yes| H
```

**Code references:** [allowMutation and routeMarkers](../../src/integration/route_markers.ts), [MasqueradeContextMiddleware](../../src/http/context_middleware.ts), [route guard selection](../../src/integration/route_guard_selection.ts), [MasqueradeService[admitOnce]](../../src/service.ts#L745), [effective authentication flow](../view-effective-account/us-actor-02-view-effective-account.md#code-flow), [shared context flow](../submit-context-token/us-context-01-submit-context-token.md#code-flow).
