# US-CONTEXT-03 — Recover a stale or restored browser workspace

**Scope:** Example-owned journey; the package does not mount this application capability.

As a support actor, I want to revalidate the identity behind my open workspace so that a restored draft or delayed response cannot silently apply to another account.

**Status:** Demo; available in the named example workspaces.
**Access:** Signed-in example operator
**Entry:** Native-session /support/json and the example Inertia React or Vue workspace.
**Documentation:** [Same-origin JSON](../../docs/guide/clients/json.md), [React](../../docs/guide/clients/react.md), [Vue](../../docs/guide/clients/vue.md).
**Source:** [JSON client](../../examples/native-session/resources/js/demo_json.js), [React history](../../examples/inertia-react/inertia/support_history.ts), [Vue history](../../examples/inertia-vue/inertia/support_history.ts).
**Coverage:** [JSON browser journey](../../examples/native-session/tests/browser/demo_json.spec.ts), [React journey](../../examples/inertia-react/tests/browser/support_journey.spec.ts), [Vue journey](../../examples/inertia-vue/tests/browser/support_journey.spec.ts).

## Acceptance criteria

- Keep the original context with each payload. Cookie-based unsafe requests also need Shield CSRF protection. A 409 or 428 requires inspection and a deliberate new action. A 503 after a transition can have an unknown outcome; inspect raw status before deciding what to do.
- The JSON example keeps raw status and stop available when an effective read fails. It freezes customer actions at the fixed deadline, checks visibility changes and discards older responses.
- The Inertia hosts clear history on the rendered destination after successful start, stop or logout. Browser restorations after support use return to the raw workspace. Revalidate before exposing identity-bound actions.

## User flow

```mermaid
flowchart TD
    A["Return to tab or receive stale-action refusal"] --> B["Inspect current identity and context"]
    B --> Q{"Fresh effective identity confirmed?"}
    Q -->|Yes| C["Create a fresh customer action"]
    Q -->|No| R["Keep customer actions closed; inspect raw status"]
```

## Code flow

```mermaid
flowchart TD
    A["act checks and submits the original payload and context"] --> P{"Response belongs to current generation?"}
    P -->|No| S["Discard response"]
    P -->|Yes| B["refresh reads raw status on success or refusal"]
    B --> Q{"Active, unexpired and loadCustomer confirms current context?"}
    Q -->|Yes| D["Render customer and permitted actions"]
    Q -->|No| E["Keep customer actions closed; raw stop when available"]
    H["React history restoration after support visit"] --> H1["Mark identity pending and replace location with /support"]
    V["Vue history restoration after customer visit"] --> V1["Visit /support with replacement"]
    W["Vue workspace freshness check"] --> W1["Fetch raw identity; compare mode, target and context"]
    W1 -->|Changed or deadline| V1
    W1 -->|Matching| W2["Enable workspace actions"]
    W1 -->|Failure| W3["Keep workspace closed; raw stop remains available"]
    R["React visible or deadline check"] --> H1
```

**Code references:** [JSON submission and refresh](../../examples/native-session/resources/js/demo_json.js#L127), [React history recovery](../../examples/inertia-react/inertia/support_history.ts), [Vue history recovery](../../examples/inertia-vue/inertia/support_history.ts), [React freshness](../../examples/inertia-react/inertia/pages/support/use_identity_freshness.ts), [Vue freshness](../../examples/inertia-vue/inertia/pages/support/use_workspace_freshness.ts).
