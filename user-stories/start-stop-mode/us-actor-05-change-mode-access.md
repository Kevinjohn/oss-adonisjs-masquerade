# US-ACTOR-05 — Change the access level of a support mode

As a signed-in actor, I want to restart my support mode with a different access level so that the mode remains fixed at the level deliberately chosen for its lifetime.

**Status:** Current; source-reviewed transition behaviour.
**Access:** Actor authenticated by the raw control guard; requesting edit still requires host `canEdit` approval.
**Entry:** Stop the current mode, refresh `GET /masquerade`, then start again with `access: view` or `access: edit`.
**Documentation:** [Access level and defaults](../../docs/guide/usage.md#read-status-and-start), [accepted access contract](../../docs/maintainers/design/spec-masquerade.md#14-view-only-default-and-per-start-edit-access-accepted-22-october-2026).
**Source:** [start/stop service transitions](../../src/service.ts), [control input](../../src/http/control_input.ts).
**Coverage:** [Core authorisation tests](../../tests/core_authorization.spec.ts), [mode transition tests](../../tests/mode_transition.spec.ts).

## Acceptance criteria

| Field                 | Control                                        | Required/default/conditions                                        |
| --------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| `access`              | Start request choice                           | Optional; `view` default or `edit`; no in-place mode change exists |
| Current context token | `_masqueradeContext` or `X-Masquerade-Context` | Read new status after stop and use its rotated token on restart    |

- Follow the [stop](us-actor-04-stop-mode.md) and [start](us-actor-01-start-stop-mode.md) inputs for the two controls. Access level remains fixed until the mode stops. To change it, stop then start a new mode; the target and policy are re-evaluated.
- `edit` is accepted only when `canEdit` returns literal `true`; absent, false, non-boolean or throwing policy does not grant edit.
- A stale context or failed restart policy is refused; an old action must not be replayed with a freshly fetched token. If a transition has an unknown commit outcome, inspect authoritative status before choosing another action.

## User flow

```mermaid
flowchart TD
    A["Active mode has fixed view or edit access"] --> B["Stop with current context"]
    B -->|Stop succeeds| C["Refresh status after stop"]
    B -->|Stop refused or unconfirmed| R["Inspect current status before attempting another action"]
    C --> D["Start a new mode with selected access"]
    D --> Q{"Current context and common start checks pass?"}
    Q -->|No| R
    Q -->|Yes| E{"Requested access is edit?"}
    E -->|No| F["Request view mode because view was selected or omitted"]
    E -->|Yes| G{"Does canEdit return literal true?"}
    G -->|No| H["Refuse requested edit; this request does not start a mode"]
    G -->|Yes| I["Request edit mode until stopped"]
    F --> X{"Remaining checks and commit succeed?"}
    I --> X
    X -->|Yes| Y["New mode with fixed access"]
    X -->|No| R
```

## Code flow

Scope: separate stop/start transitions; the service exposes no in-place access mutation.

```mermaid
flowchart TD
    A["MasqueradeController.stop"] --> B["MasqueradeService.stop attempts idle transition"]
    B -->|Stop fails| R
    B -->|Unknown commit| U
    B -->|Committed or already idle| C["MasqueradeController.status reads current ModeView"]
    C -->|Status fails| R
    C --> D["MasqueradeController.start parses new input"]
    D --> E["MasqueradeService.start checks context, idle row, selection and canMasquerade"]
    E -->|Refused| R["Propagate refusal"]
    E --> F{"Requested access is edit?"}
    F -->|No| G["Check request-local policy and stamps; CAS view mode"]
    F -->|Yes| H{"canEdit returns literal true?"}
    H -->|No| I["Refuse start; this request does not start a mode"]
    H -->|Yes| J["Check request-local policy and stamps; CAS edit mode"]
    G -->|Applied| K["Return mode and rotated context"]
    J -->|Applied| K
    G -->|Refused or failed| R
    J -->|Refused or failed| R
    G -->|Unknown commit| U["Inspect authoritative status before another action"]
    J -->|Unknown commit| U
```

**Code references:** [service start/stop](../../src/service.ts), [control parser](../../src/http/control_input.ts), [access contract](../../docs/maintainers/design/spec-masquerade.md#14-view-only-default-and-per-start-edit-access-accepted-22-october-2026).
