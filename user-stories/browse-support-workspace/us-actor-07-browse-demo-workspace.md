# US-ACTOR-07 — Browse the example support workspace

As a signed-in demo user, I want to inspect the support workspace and the customer accounts it offers so that I can tell whether I can begin a support session.

**Status:** Demo.
**Access:** Signed-in demo account. Customer choices require the host's demo operator flag.
**Entry:** Open `/support` in the native-session Edge, Inertia React or Inertia Vue example, or `/support/json` in the native-session example.
**Documentation:** [Edge walkthrough](../../docs/guide/walkthrough.md), [React example](../../examples/inertia-react/README.md), [Vue example](../../examples/inertia-vue/README.md), [JSON client](../../docs/guide/clients/json.md).
**Source:** [Edge workspace](../../examples/native-session/app/controllers/demo_controller.ts), [React workspace](../../examples/inertia-react/app/controllers/demo_controller.ts), [Vue workspace](../../examples/inertia-vue/app/controllers/demo_controller.ts), [JSON shell](../../examples/native-session/app/controllers/demo_json_controller.ts).
**Coverage:** [Edge browser workspace](../../examples/native-session/tests/browser/support_workspace.spec.ts), [JSON browser workspace](../../examples/native-session/tests/browser/demo_json.spec.ts).

## Acceptance criteria

- The workspace is read-only and shows the raw signed-in account. Customer options come from active users whose email matches a seeded non-operator demo account. Only an actor flagged as a demo operator receives those options.
- When idle, browse choices in **Customer**. Edge displays an empty-state message instead of the form when the seeded choices are missing. Standard accounts receive an explanation in Edge and React, disabled controls and an explanation in Vue, and no customer options in the JSON client.
- An active status replaces the start picker with current-mode information and recovery controls. A target label or available customer choice does not establish effective admission; the customer view and start both check the selected identity when used. The JSON shell waits for the separate status request before exposing the picker.
- Opening the workspace changes no mode or customer state. [Starting a mode](../start-stop-mode/us-actor-01-start-stop-mode.md) and [recovering stale workspace actions](../submit-context-token/us-context-03-recover-browser-intent.md) use separate flows.

## User flow

```mermaid
flowchart TD
    A["Open the support workspace"] --> B{"Authenticated as a demo account?"}
    B -->|No| X["Follow the demo sign-in flow"]
    B -->|Yes| C{"Current support mode?"}
    C -->|Active| D["Inspect recorded mode and recovery controls"]
    C -->|Idle with customer choices| E["Browse Customer options"]
    C -->|Idle without choices| F["See the empty or unavailable picker"]
    C -->|Status lookup fails| G["See the host error or refresh status in the JSON client"]
```

## Code flow

Scope covers workspace reads and rendering, through the handoff to starting or recovering a mode.

```mermaid
flowchart TD
    A["GET /support or /support/json uses raw web auth"] --> B{"Workspace entry?"}
    B -->|Edge or React| C["DemoController.status reads raw actor and runtime.service.status"]
    B -->|Vue| V["DemoController.workspace reads raw actor and runtime.service.status"]
    B -->|JSON shell| J["DemoJsonController.shell reads raw actor"]
    C -->|Status failure| X["Propagate to the host error handler"]
    V -->|Status failure| X
    C --> D["For operators, query active users with seeded non-operator emails"]
    V --> D
    J --> D
    D -->|Edge, React or Vue| E["Read recorded target for active status and render workspace"]
    D -->|JSON| K["Render pages/demo_json with projected customer choices"]
    K --> L["Browser refresh reads GET /masquerade"]
    L -->|Failure| M["Freeze customer actions and offer Check current status"]
    L -->|Idle| N["renderStatus reveals the picker"]
    L -->|Active| O["Hand off to the JSON customer freshness flow"]
```

**Code references:** [Edge routes](../../examples/native-session/start/demo_routes.ts), [React routes](../../examples/inertia-react/start/demo_routes.ts), [Vue routes](../../examples/inertia-vue/start/demo_routes.ts), [JSON routes](../../examples/native-session/start/demo_json_routes.ts), [Edge view](../../examples/native-session/resources/views/pages/demo_workspace.edge), [React view](../../examples/inertia-react/inertia/pages/support/workspace.tsx), [Vue view](../../examples/inertia-vue/inertia/pages/support/workspace.vue), [JSON view](../../examples/native-session/resources/views/pages/demo_json.edge), [JSON freshness flow](../submit-context-token/us-context-03-recover-browser-intent.md#code-flow).
