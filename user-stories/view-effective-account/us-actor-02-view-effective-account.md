# US-ACTOR-02 — Read customer routes as the effective account

As an authorised support actor with an active mode, I want covered business routes to resolve the target account as their effective identity so that I can inspect the customer's view without acquiring the customer's credentials.

**Status:** Current; source-reviewed native-session and native access-token integrations.
**Access:** Actor retains their raw session or opaque access token; host `canMasquerade` and per-request admission determine whether the target is effective.
**Entry:** Business route uses `web_effective` or host-configured `api_effective` (or the configured effective alias); `MasqueradeContextMiddleware` runs after auth initialisation and before the effective guard authenticates.
**Documentation:** [Use the effective customer identity](../../docs/guide/usage.md#use-the-effective-customer-identity), [security identity boundary](../../docs/guide/security.md#actor-target-and-scope).
**Source:** [EffectiveSessionGuard](../../src/auth/effective_session_guard.ts), [EffectiveAccessTokensGuard](../../src/auth/effective_access_tokens_guard.ts), [request admission](../../src/service.ts).
**Coverage:** [Session guard tests](../../tests/effective_session_guard.spec.ts), [access-token guard tests](../../tests/effective_access_tokens_guard.spec.ts), [route guard tests](../../tests/route_guard_selection.spec.ts).

## Acceptance criteria

- In idle state, the effective guard authenticates the raw actor. In an admitted active mode, it exposes the target user for covered business routes while the raw guard remains the credential owner.
- The service rechecks actor and target eligibility, security stamps and `canMasquerade` for active requests; edit modes also recheck `canEdit`.
- Expired or invalidated mode rejects the triggering request with context-changed behaviour; it does not silently retry that request as the actor. A later new idle request uses the actor.
- A host `canUseRequest` refusal rejects only the current request and keeps the active mode unchanged.
- The effective access-token user type does not promise `currentAccessToken`; this is a type-level `Omit` only, and in idle state the facade returns the raw actor object unchanged. Read the actor's token through the raw guard, never through the effective user. Host wiring selects the effective token guard explicitly.
- A new `authenticate()` attempt clears the guard’s exposed user and `context` while it is pending; concurrent pending calls share the same attempt. If the raw guard logged out or now holds a different actor, the effective facade stops exposing the admitted user and context. Successful effective-route authentication supplies actor and effective IDs and incarnations, plus the mode ID and access while masquerading. Raw fallback leaves it undefined. [Effective guard context](../../docs/guide/account-kit.md#read-the-view-as-context-from-the-effective-guard)
- The package never logs in as the target, mints a target credential, or combines actor and target permissions.

## User flow

```mermaid
flowchart TD
    A["Actor requests covered business data with own session or token"] --> B{"Mode state?"}
    B -->|Idle| C["Route sees actor after normal authentication"]
    B -->|Active| E{"Mode expired?"}
    E -->|Yes| F["Clear mode and refuse this request; refresh status"]
    E -->|No| D["Recheck actor, target and global mode policy"]
    D --> V{"Mode invalidated?"}
    V -->|Yes| F
    V -->|No| G{"Host request-local policy allows?"}
    G -->|No| H["Refuse request; keep active mode"]
    G -->|Yes| I["Route sees effective target; raw credential remains actor-owned"]
```

## Code flow

Scope: effective session or access-token guard through cached service admission; the host handler then applies its normal target-side authorisation.

```mermaid
flowchart TD
    A["EffectiveSessionGuard or EffectiveAccessTokensGuard.authenticate starts or joins a pending attempt"] --> B["resolveRuntime(ctx) and runtime.selectGuard(ctx)"]
    B --> C{"Effective alias selected?"}
    C -->|No| D["Authenticate raw guard; context stays undefined"]
    C -->|Yes| E["runtime.admit(ctx) calls MasqueradeService admission"]
    E --> F{"Raw actor authenticated and owner row valid?"}
    F -->|No| W1["Propagate the authentication or read refusal"]
    F -->|Yes| F2{"Idle, active valid or expired/invalid?"}
    F2 -->|Idle| G["buildAdmittedProjection uses actor as effective subject"]
    F2 -->|Expired or invalid| H["Attempt to clear the mode using compare-and-set"]
    H -->|Applied| H1["Throw E_MASQUERADE_CONTEXT_CHANGED"]
    H -->|Conflict or failure| H2["Propagate refusal; inspect authoritative status"]
    F2 -->|Active valid| I["local checks canUseRequest"]
    I --> J{"Request permitted?"}
    J -->|No| K["Reject request without clearing mode"]
    J -->|Yes| J2{"Still unexpired after policy checks?"}
    J2 -->|No| H
    J2 -->|Yes| L["buildAdmittedProjection uses target as effective subject"]
    G --> E2{"assertContextEnforced: missing middleware for active mode, unsafe request or supplied context header?"}
    L --> E2
    E2 -->|Yes| Z["Throw E_MASQUERADE_UNAVAILABLE"]
    E2 -->|No, either transport| P{"Selected raw guard still holds the admitted actor?"}
    P -->|No| W["Throw native unauthorised"]
    P -->|Yes| M["Expose admitted effective user and context"]
    M -->|Later raw login or logout| W2["Facade reads as unauthenticated if the raw state diverges"]
```

**Code references:** [Session facade](../../src/auth/effective_session_guard.ts), [access-token facade](../../src/auth/effective_access_tokens_guard.ts), [shared guard authentication](../../src/auth/effective_guard_authentication.ts), [service admission and local policy](../../src/service.ts), [native access-token wiring](../../docs/guide/access-tokens.md), [effective user type (type-only Omit)](../../src/auth/effective_access_tokens_guard.ts), [security contract](../../docs/guide/security.md#actor-target-and-scope), [token guard tests](../../tests/effective_access_tokens_guard.spec.ts).
