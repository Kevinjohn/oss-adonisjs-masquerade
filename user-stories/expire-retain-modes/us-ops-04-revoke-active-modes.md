# US-OPS-04 — Revoke one or all active support modes

As a host operator, I want to stop a selected actor's mode or confirm stopping all modes so that I can revoke active support access during operations or incident response.

**Status:** Operator; Ace stop command is available when configured.
**Access:** Host operator with server command access and control-store access.
**Entry:** `node ace masquerade:stop --actor id [--incarnation value] [--namespace value]` or `node ace masquerade:stop --all [--force]`.
**Documentation:** [See and end active modes](../../docs/guide/operations.md#see-and-end-active-modes).
**Source:** [StopCommand](../../commands/stop.ts), [stopActiveModes](../../src/stop_modes.ts).
**Coverage:** [Stop command tests](../../tests/mode_commands.spec.ts), [stop mode tests](../../tests/stop_modes.spec.ts).

## Acceptance criteria

| Option          | Control      | Required/default/conditions                                                                                     |
| --------------- | ------------ | --------------------------------------------------------------------------------------------------------------- |
| `--actor`       | String flag  | Required unless `--all`; actor account ID                                                                       |
| `--incarnation` | String flag  | Optional with `--actor`; disambiguates a deleted/reused account; required when `--namespace` differs            |
| `--namespace`   | String flag  | Optional with `--actor`; authority namespace of the mode, defaulting to the configured authority namespace      |
| `--all`         | Boolean flag | Selects every active mode in every namespace; mutually exclusive with `--actor`, `--incarnation`, `--namespace` |
| `--force`       | Boolean flag | Skips confirmation for `--all` only                                                                             |

- Exactly one of `--actor` or `--all` is required; `--incarnation` and `--namespace` are allowed only with `--actor`. Stopping a mode in a namespace other than the configured authority namespace requires `--incarnation`.
- `--all` prompts “End every active mode in every namespace?” unless `--force`; declining reports “Nothing stopped.”
- The command uses the configured authority when supplied. If omitted, it reads the authority from the [configured runtime](../configure-masquerade/us-setup-03-register-integration-callbacks.md).
- When Lucid skips a malformed or revision-exhausted row, `--all` warns once per owner and continues through eligible modes. Skipped rows are excluded from both counts and may remain even when the remaining eligible batch is empty. The warning identifies their owners for store inspection.
- A well-formed explicit owner with no active matching row returns zero; resolving an omitted incarnation may fail if the actor cannot be found. Invalid input or unavailable storage returns an error. A successful operator stop records an `invalidated` event, not `stopped`; expired rows clear with `expired` without increasing the stopped count. Bulk stop scans batches of 100 until empty, a batch makes no progress, or 100 batches have been processed; single-actor stop allows three total attempts when transitions conflict. Contention can leave modes active after `--all`. Check status and retry remaining work. The command also reports cleared expired modes when nonzero. Failures during the bulk scan and uncertain single-actor commits report the confirmed stopped count and any indeterminate commit; `E_MASQUERADE_STOP_PROGRESS` is a class with public code `E_MASQUERADE_UNAVAILABLE`.

## User flow

```mermaid
flowchart TD
    A["Run masquerade:stop with actor or all"] --> B{"Valid mutually exclusive options?"}
    B -->|No| C["See usage error"]
    B -->|Actor| D["Stop that actor's mode"]
    B -->|All| E{"Confirm or pass force?"}
    E -->|Decline| F["Nothing is stopped"]
    E -->|Confirm| G["Attempt to stop active modes"]
    D --> H{"Selection resolves and operation succeeds?"}
    G --> H
    G -->|Skipped rows reported| K["See skipped owners for store inspection"]
    H -->|No| J["See input, unresolved incarnation or unavailable error"]
    H -->|Yes| I["Report actual stopped count, possibly zero; check status and retry contention"]
```

## Code flow

Scope: CLI operator request through `stopActiveModes` and per-owner state transitions.

```mermaid
flowchart TD
    A["StopCommand.run"] --> B{"Valid actor/all/incarnation/namespace flags?"}
    B -->|No| X["Log usage error; exitCode 1"]
    B -->|Yes| C{"all and force is false?"}
    C -->|Yes| D["Prompt for confirmation across all namespaces"]
    D -->|Declined| E["Log Nothing stopped and return"]
    D -->|Confirmed| P{"Masquerade config provides authority?"}
    C -->|No| P
    P -->|Config missing| Z["Throw InvalidArgumentsException"]
    P -->|Authority supplied| F["Validate namespace and cross-namespace incarnation, then stopActiveModes uses runtime store or opens configured store"]
    P -->|Authority omitted| R["Resolve masquerade.runtime and use runtime.config.authority"]
    R --> F
    P -->|Setup resolution fails| Z2["Propagate ordinary failure"]
    F -->|Invalid namespace or missing cross-namespace incarnation| X
    F -->|Store open fails| Z2
    F -->|Store ready| M{"Selector?"}
    M -->|Single owner| A1["Validate actor ID, namespace, and incarnation (or resolve incarnation)"]
    A1 -->|Invalid selection| X2["Log input error and set exitCode 1"]
    A1 -->|Authority failure| Z2
    A1 -->|Owner resolved| A2["Read and validate current row"]
    A2 -->|Missing or idle| J0["Log No active mode for actor in namespace; exitCode 0"]
    A2 -->|Read failure| Z2
    A2 -->|Active| A3["CAS invalidation or expiry for current revision"]
    A3 -->|Applied invalidation or expiry| J
    A3 -->|Conflict and attempts remain| A2
    A3 -->|Three conflicts or ordinary failure| Z2
    A3 -->|Unknown commit| Y["completed logs failure phase, confirmed counts, commit uncertainty when applicable and formatted Cause"]
    Z2 --> Z3["completed delegates unavailable errors with a cause to logUnavailableErrorCause; otherwise Ace renders the error"]
    M -->|Bulk| B1["Validate batch size and initialize counts"]
    B1 -->|Invalid| Z2
    B1 -->|Valid| S["Fetch activeBatch without cutoff to include lapsed rows"]
    S -.->|Lucid reports skipped owner| T["SkippedModeReporter warns once per owner"]
    S -->|Empty| J["Log confirmed stopped and cleared-expired counts"]
    S -->|Read or batch validation fails| Y
    S -->|Candidates| B2["Validate each candidate; reread owner row and compare active revision with snapshot"]
    B2 -->|Invalid candidate or read fails| Y
    B2 -->|Moved or inactive| B5["Skip candidate and track whether it moved forward"]
    B2 -->|Matches| B3["CAS invalidation or expiry; count confirmed changes"]
    B3 -->|Transition failure| Y
    B3 -->|Conflict and no progress yet| B4["Reread once to assess progress"]
    B4 -->|Read fails| Y
    B4 --> B5
    B3 -->|Invalidation or expiry applied, or conflict after progress| B6{"More candidates in this batch?"}
    B5 --> B6
    B6 -->|Yes| B2
    B6 -->|No, progress and budget remains| S
    B6 -->|No, stalled or batch cap| B7["Log confirmed counts, scan stop reason and retry instruction"]
```

**Code references:** [CLI cause handling](../../src/format_error_cause.ts), [StopCommand](../../commands/stop.ts), [stopActiveModes](../../src/stop_modes.ts), [Lucid activeBatch](../../src/stores/lucid.ts), [warning formatter](../../src/skipped_mode_reporter.ts), [operator guide](../../docs/guide/operations.md#see-and-end-active-modes).
