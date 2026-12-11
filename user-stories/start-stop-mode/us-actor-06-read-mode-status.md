# US-ACTOR-06 — Read support mode status and context

As a signed-in actor, I want to read my current support mode and context token so that I can show my mode state and submit a current control or business request.

**Status:** Current; source-reviewed HTTP control.
**Access:** Actor authenticates with the configured raw control guard. With access tokens, the selected native or Account Kit adapter requires the token to grant the host-configured `ability` before the actor is resolved and the row is read. Status does not grant target access or permission to start or stop a mode.
**Entry:** Read the status route mounted by `runtime.registerRoutes()`. It defaults to `GET /masquerade`; a custom `prefix` changes the path.
**Documentation:** [Read status and start](../../docs/guide/usage.md#read-status-and-start).
**Source:** [MasqueradeController.status](../../src/http/masquerade_controller.ts), [MasqueradeService.status](../../src/service.ts), [mode projection](../../src/mode_projection.ts).
**Coverage:** [HTTP controller tests](../../tests/http_controllers.spec.ts), [service transition tests](../../tests/core_service.spec.ts).

## Acceptance criteria

- The response shows the current idle or active `ModeView` and a context token. An expired active row is presented as idle with the persisted row's context token; status does not clear the row, recheck target admission policy, or write mode state. A later start can clear the expired row and refuse with changed context, requiring a fresh status read.
- The context token identifies the current mode context for freshness checks; it does not authorise business access or replace route policy, context middleware, or the raw actor credential.

- The controller returns HTTP 200 JSON with `Cache-Control: no-store` and `Vary: Accept, X-Masquerade-Context`.
- `ModeView` always contains `isMasquerading` and `contextToken`; active views additionally contain `targetId`, `access`, `startedAt` and `expiresAt`. It does not expose the start reason, target credentials or full user models.
- The separate service API `resolveView(request)` uses the same memoised business admission as `resolve(request)`, rather than this read-only status path. If that admission successfully clears an expired or invalid mode, `resolveView` can return its resulting idle view while `resolve` and authentication keep rejecting the original request. Other failures propagate. See [the admission flow](../protect-native-account/us-account-03-invalidate-account-snapshot.md#code-flow).

## User flow

```mermaid
flowchart TD
 A["Actor requests status with raw control credentials"] --> B{"Can the control route read stored mode state?"}
 B -->|No| C["Receive a refusal or unavailable response"]
 B -->|Yes| D["See idle or unexpired active mode and current context token"]
 D --> E{"Does a later covered business admission trigger expiry or policy invalidation?"}
 E -->|No| F["Use context token for the intended control or covered unsafe request"]
 E -->|Yes| G["Admission processes the mode and refuses stale context; read status again"]
```

## Code flow

Scope: raw-guarded status read. It presents expired rows as idle without clearing them or revalidating target policy.

```mermaid
flowchart TD
 A["runtime.registerRoutes mounts GET / with raw-auth route middleware"] --> B["MasqueradeController.status"]
 B --> C["#control sets no-store and Vary; #requireRawRuntime resolves runtime and requires raw selection"]
 C --> D["CoreService.status authenticates through selected adapter; token adapter checks configured ability before mode read"]
 D --> D1["Read owner row and reject an exhausted revision"]
 C -->|Runtime unavailable or non-raw selection| X["Propagate unavailable"]
 D -->|Authentication or ability failure| Y["Propagate refusal"]
 D1 -->|Read or revision failure| Y
 D1 --> Q1{"Active row has expired?"}
 Q1 -->|Clock failure| Y
 Q1 -->|Yes| E1["Return idle view with persisted context token"]
 Q1 -->|No| E["buildModeView projects idle/active fields and context token"]
 E --> F["#control returns HTTP 200 JSON with the ModeView"]
 E1 --> F
 P["Separate service.resolveView(request)"] --> Q["#observeAdmission starts or reuses the memoised outcome; admitOnce uses the same outcome and throws on rejection"]
 Q -->|Admitted| R["Return admitted.view"]
 Q -->|Successfully expired or invalidated here| S["Return cached idle view; resolve and guards still reject this request"]
 Q -->|Other failure| T["Propagate failure without admission retry"]
```

**Code references:** [route mount](../../src/http/control_routes.ts), [controller](../../src/http/masquerade_controller.ts), [service status](../../src/service.ts), [mode projection](../../src/mode_projection.ts), [native token adapter](../../src/native/access_tokens_authority.ts), [Account Kit adapter](../../src/account_kit/authority.ts)
