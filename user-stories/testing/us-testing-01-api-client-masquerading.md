# US-TESTING-01 — Exercise support mode in API client tests

**Scope:** Public test-support API; not a production journey.

As an application test author, I want to exercise a real support mode through the API client so that my route tests include the host's authentication, context, policy and audit boundaries.

**Status:** Current; source-reviewed Japa API-client plugin.
**Access:** Register `masqueradeApiClient()` after auth, session and Shield API-client plugins. The same request must have `loginAs(actor)` credentials when setup runs.
**Entry:** In an API test, chain `.loginAs(actor).masquerading(target, options)` before sending the request.
**Documentation:** [Testing your routes](../../docs/guide/testing.md)
**Source:** [`src/plugins/api_client.ts`](../../src/plugins/api_client.ts)
**Coverage:** [`tests/api_client_plugin.spec.ts`](../../tests/api_client_plugin.spec.ts), [native-session helper scenario](../../examples/native-session/tests/functional/masquerading_helper.spec.ts)

## Acceptance criteria

- `target` is a model with an `id` or a string, number or bigint ID. A numeric ID must be a safe integer and an ID string must be nonempty. The helper sends a string ID; the server validates the canonical request. Options can be omitted and include `access` (server default `view` or explicit `edit`), `reason`, `durationSeconds` and `prefix`; per-request prefix overrides the plugin prefix, whose default is `/masquerade`.
- Before the requested route, the plugin uses the `loginAs` actor's credentials to read status and start through the real control routes with the current status context. The host's limiter, policy callbacks, security-stamp checks and audit path therefore run.
- The plugin adds the active context header to unsafe methods only when the request does not already carry one; an explicitly supplied header is preserved so tests can exercise stale or mismatched context. Cookie-authenticated unsafe requests still need Shield CSRF.
- Setup requires `loginAs`. Status and start must return HTTP 200 with a boolean `isMasquerading` and a string `contextToken`. Preflight status must be idle. Start must return `isMasquerading: true`. A failed check prevents the protected request.
- After the tested response, the plugin reads cleanup status and stops only if the mode is still active with the exact context token returned by setup. This is independent of the tested response status. A cleanup status or stop response of 401 fails cleanup because the helper cannot verify it. Cleanup responses must pass the same HTTP 200 and field checks. Cleanup status accepts either state, and stop must return `isMasquerading: false`. A failed check fails cleanup and the test. This is an after-response cleanup path, not a guarantee that every interruption runs stop.

## User flow

```mermaid
flowchart TD
 A["Test author registers plugin after auth, session and Shield plugins"] --> B["Build request with loginAs(actor) and masquerading(target, options)"]
 B --> C{"Did setup pass the HTTP 200 and field checks, with preflight idle and start active?"}
 C -->|No| D["Fail setup; do not send target request"]
 C -->|Yes| E["Send request with current context on unsafe method unless explicit header supplied"]
 E --> F["Assert host route behaviour and response"]
 F --> G{"Cleanup status response is 401?"}
 G -->|Yes| K["Fail cleanup and test"]
 G -->|No| J{"Status is 200 with boolean isMasquerading and string contextToken?"}
 J -->|No| K["Fail cleanup and test"]
 J -->|Yes| L{"Mode remains active with original context?"}
 L -->|No| M["Finish without stop"]
 L -->|Yes| I["Stop active mode through original start context"]
 I --> N{"Stop is 200 with isMasquerading false and string contextToken?"}
 N -->|No| K
 N -->|Yes| O["Finish cleanup"]
```

## Code flow

Scope: Japa API client test plugin through the host's actual control routes and the tested route.

```mermaid
flowchart TD
 A["masqueradeApiClient registers request.masquerading; the macro normalises targetId"] --> B["ApiClient setup requires same-request loginAs authData"]
 B -->|Credential missing| E
 B --> C["GET status and require a valid idle response"]
 C -->|Invalid or active| E
 C -->|Idle| C2["POST start with idle context; add Shield CSRF when available"]
 C2 --> D{"Valid 200 response with start active?"}
 D -->|No| E["Throw setup error before tested request"]
 D -->|Yes| F["Set unsafe context header only if caller did not set it"]
 F --> G["Send tested request through real host route"]
 G --> H["After response, GET status"]
 H --> I{"Status is 401?"}
 I -->|Yes| X
 I -->|No| V{"Status is 200 with boolean isMasquerading and string contextToken?"}
 V -->|No| X["Throw cleanup error; fail test"]
 V -->|Yes| K{"Active and token equals started.contextToken?"}
 K -->|No| L["Finish cleanup"]
 K -->|Yes| M["POST stop with started.contextToken; add Shield CSRF when available"]
 M --> W{"Stop is 200 with isMasquerading false and string contextToken?"}
 W -->|No| X
 W -->|Yes| L
```

**Code references:** [plugin](../../src/plugins/api_client.ts), [testing guide](../../docs/guide/testing.md), [real control routes](../../src/http/control_routes.ts), [plugin tests](../../tests/api_client_plugin.spec.ts)
