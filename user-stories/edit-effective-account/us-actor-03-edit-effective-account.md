# US-ACTOR-03 — Make an allowed mutation during support

As a support actor, I want to make a customer-owned mutation only when I start an editable mode and the route opts in so that ordinary customer authorisation remains in force.

**Status:** Current; source-reviewed admission and route-marker behaviour.
**Access:** Active mode with `access: edit`, host `canEdit` returning literal `true`, an `allowMutation()` route marker, and the target account's normal permission.
**Entry:** Unsafe business route marked with `allowMutation()` and authenticated through the effective guard.
**Documentation:** [Use the effective customer identity](../../docs/guide/usage.md#use-the-effective-customer-identity), [view-only and edit policy](../../docs/guide/security.md#actor-target-and-scope).
**Source:** [route marker](../../src/integration/route_markers.ts), [request middleware](../../src/http/context_middleware.ts), [service admission](../../src/service.ts).
**Coverage:** [Context middleware tests](../../tests/http_context_middleware.spec.ts), [edit-mode tests](../../tests/core_authorization.spec.ts).

## Acceptance criteria

- View is selected explicitly or is the omitted `access` default; an edit request without approval is refused, never silently downgraded. An edit start requires `canEdit({ actor, target, reason, request })` to return exactly `true`; active edit admission rechecks `canEdit({ actor, target })`.
- For an active mode, `masqueradeContext` rejects sensitive routes for every HTTP method. On other unsafe requests it rejects access other than `edit` or a missing `allowMutation()` marker.
- `allowMutation()` only marks a route; it does not grant target-side permission. The handler's ordinary Bouncer or authorisation check must still allow the effective target.
- Sensitive routes remain blocked even when a route also has `allowMutation()`. `GET`, `HEAD` and `OPTIONS` are safe; all other methods are unsafe. Function markers and inherited group markers are recognised. The named alternative requires registration as `masquerade` and `{ marker: 'sensitive' }` or `{ marker: 'allowMutation' }`; an unrecognised placement fails at request time. Marker middleware itself grants no permission and persists nothing.

## User flow

```mermaid
flowchart TD
    A["Actor requests an edit mode"] --> B{"Does host policy allow edit?"}
    B -->|No| C["Requested edit is refused; no downgrade occurs"]
    B -->|Yes| D["Actor submits an unsafe customer action with current context"]
    D --> E{"Route allows mutation and is not sensitive?"}
    E -->|No| F["Action is refused"]
    E -->|Yes| G{"Target's normal permission allows it?"}
    G -->|No| F
    G -->|Yes| H["Customer-owned mutation completes"]
```

## Code flow

Scope: route policy middleware; the host handler performs its normal target authorisation and persistence after `next()`.

```mermaid
flowchart TD
    A["new MasqueradeContextMiddleware().handle(ctx, next)"] --> A2{"Effective route?"}
    A2 -->|No| H
    A2 -->|Yes| B["Mark context enforced; runtime.admit(ctx)"]
    B --> C{"Admission succeeds, including canEdit recheck for active edit?"}
    C -->|Native unauthorised| K["next() hands off to named Auth"]
    C -->|Other failure| Z["Propagate admission refusal"]
    C -->|Yes| D["Check context for unsafe requests or supplied header under configured enforcement"]
    D --> X{"Context accepted or report mode?"}
    X -->|No| Y["Throw context error"]
    X -->|Yes| E{"Active mode and routeMarkers(ctx).sensitive?"}
    E -->|Yes, any method| F["Throw E_MASQUERADE_ACTION_BLOCKED"]
    E -->|No| G{"Active mode and unsafe method?"}
    G -->|No| H["next() to host authorisation and handler"]
    G -->|Yes| I{"Edit access and allowMutation marker?"}
    I -->|No| F
    I -->|Yes| H
```

**Code references:** [allowMutation and routeMarkers](../../src/integration/route_markers.ts), [masqueradeContext](../../src/http/context_middleware.ts), [MasqueradeService[admitOnce]](../../src/service.ts), [security rules](../../docs/guide/security.md#actor-target-and-scope), [shared context flow](../submit-context-token/us-context-01-submit-context-token.md#code-flow).
