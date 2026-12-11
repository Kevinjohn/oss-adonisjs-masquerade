# US-CONTEXT-01 — Submit a request with the current mode context

As a signed-in actor using a covered form or client, I want to submit the context token captured with that action so that a stale request cannot run under a different support mode.

**Status:** Current; source-reviewed middleware behaviour.
**Access:** Authenticated effective-guard business routes; token is bound to the raw actor and is not a credential. Integrated API tokens additionally need the configured `masquerade` ability.
**Entry:** `_masqueradeContext` on a form or `X-Masquerade-Context` on a client request; unsafe methods also retain the host CSRF requirement.
**Documentation:** [Context token contract](../../docs/guide/glossary.md), [JSON client](../../docs/guide/clients/json.md), [security](../../docs/guide/security.md#context-tokens-and-browser-clients).
**Source:** [MasqueradeContextMiddleware](../../src/http/context_middleware.ts), [requireContext](../../src/context_token.ts).
**Coverage:** [Context middleware tests](../../tests/http_context_middleware.spec.ts), [context token tests](../../tests/context_token.spec.ts).

## Acceptance criteria

| Field or header        | Control                          | Required/default/conditions                                                           |
| ---------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| `_masqueradeContext`   | Hidden form field                | Current token from the rendered action; used for unsafe form requests                 |
| `X-Masquerade-Context` | HTTP header                      | Current token from `GET /masquerade`; used for unsafe client requests                 |
| Shield CSRF token      | Host form/client field or header | Still required by cookie-authenticated writes; Masquerade context does not replace it |

- If both context transports are supplied when checking context, they must match. In enforce mode, missing or stale context on an unsafe request is rejected. GET, HEAD and OPTIONS need no token by default. Supplying the header triggers the freshness check even for those methods. HTTP control bodies are limited to 8 KiB; JSON and URL-encoded forms are supported, multipart and unknown fields are refused.
- State-changing start and stop rotate context; an authorised idle/absent stop returns unchanged context; clients refresh status and rebuild the action instead of fetching a new token and replaying old intent.
- On API token routes, the token ability is checked separately from context freshness and cannot upgrade the mode access level.

## User flow

```mermaid
flowchart TD
    A["Render action with current context token"] --> B["Submit unsafe request with that token; CSRF for cookie clients"]
    B --> C{"Token matches current mode?"}
    C -->|No| R{"Enforce mode?"}
    R -->|Yes| D["Receive context refusal; refresh status and rebuild the action"]
    R -->|No, report mode| L["Log mismatch"]
    L --> E["Continue to route policy checks"]
    C -->|Yes| E
```

## Code flow

Scope: router middleware on effective routes; context enforcement must run after auth initialisation and before the handler.

```mermaid
flowchart TD
    A["new MasqueradeContextMiddleware().handle(ctx, next)"] --> A2{"Route has guards or named Auth?"}
    A2 -->|No| D
    A2 -->|Yes| B["Set no-store; runtime.selectGuard"]
    B -->|Invalid selection or runtime unavailable| R
    B --> C{"Selected guard is effective?"}
    C -->|No| D["next() without effective-mode admission"]
    C -->|Yes| E["runtime.admit(ctx)"]
    E --> Q{"Admission succeeds?"}
    Q -->|Native unauthorised| D
    Q -->|Other failure| R["Propagate admission refusal"]
    Q -->|Yes| F{"Unsafe request or context header present?"}
    F -->|No| G["Check sensitive and mutation route markers"]
    F -->|Yes| H["readContextToken detects conflicting transports; requireContext checks the admitted contextToken"]
    H --> I{"Context accepted?"}
    I -->|Yes| G
    I -->|No| T{"Enforce mode?"}
    T -->|Yes| J["Throw E_MASQUERADE_CONTEXT_CHANGED or REQUIRED"]
    T -->|No| U["Log warning"]
    U --> G
    G -->|Allowed| K["Mark context enforced; next()"]
    G -->|Blocked| V["Throw route-policy error"]
```

**Code references:** [middleware](../../src/http/context_middleware.ts), [requireContext](../../src/context_token.ts), [security contract](../../docs/guide/security.md#context-tokens-and-browser-clients), [middleware tests](../../tests/http_context_middleware.spec.ts).

## Middleware and error handling

Register the default or named `MasqueradeContextMiddleware` after Auth initialisation and before silent auth. Its `handle(ctx, next)` owns admission, freshness and route checks; there is no exported `masqueradeContext` function. Public routes without Auth pass through. In report mode a stale or missing context on a covered unsafe business request logs a warning; active-mode restrictions still apply. In enforce mode the same context error prevents the handler from running.

A host exception handler can call `renderMasqueradeError(ctx, error)`. It returns false for framework and host exceptions. A Masquerade error produces a no-store JSON response with the stable code and a host translation at `errors.<code>` when available, falling back to English. Blocked actions additionally identify the cause in `blockedBy`.

**Source:** [context middleware](../../src/http/context_middleware.ts), [error renderer](../../src/http/errors.ts), [error response](../../src/errors.ts). **Coverage:** [error contracts](../../tests/errors.spec.ts), [middleware](../../tests/http_context_middleware.spec.ts).
