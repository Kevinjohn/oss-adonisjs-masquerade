# US-OPS-01 — Inspect active support modes

As a Masquerade operator, I want to list active support modes so that I can see which actors are viewing which targets and when each mode expires.

**Status:** Operator; Ace command is available when configured.
**Access:** Host operator with command access and configured control store.
**Entry:** `node ace masquerade:status [--limit n]`.
**Documentation:** [See active modes](../../docs/guide/operations.md#see-and-end-active-modes).
**Source:** [StatusCommand](../../commands/status.ts), [listActiveModes](../../src/active_modes.ts).
**Coverage:** [Mode command tests](../../tests/mode_commands.spec.ts), [active mode tests](../../tests/active_modes.spec.ts).

## Acceptance criteria

| Option    | Control     | Required/default/conditions                                                                              |
| --------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| `--limit` | Number flag | Defaults to 50 (`DEFAULT_ACTIVE_MODE_LIMIT`); safe integer from 1 through 1000 (`MAX_ACTIVE_MODE_LIMIT`) |

- The command renders namespace, actor, actor incarnation, target, access and expiry for each returned mode.
- Status supplies the same time cutoff for the store scan and the final expiry filter. Built-in stores filter lapsed rows before the limit and order candidates oldest update first. The command shows an empty result or a first-page notice when the returned count reaches the limit.
- Lucid skips malformed or revision-exhausted rows within its scan range. The command warns once per owner, with binary owner components rendered as hexadecimal. The limit caps results, and Lucid may inspect extra rows to fill the page. Status leaves mode rows and audit events untouched.
- Invalid limits or missing Masquerade configuration fail rather than silently returning an empty result.

## User flow

```mermaid
flowchart TD
    A["Run node ace masquerade:status"] --> B{"Need a larger page?"}
    B -->|Yes| C["Set --limit within supported range"]
    B -->|No| D["Review first page"]
    C --> E["Review output"]
    D --> E
    E -->|Success| F["See active mode rows or no active modes"]
    E -->|Invalid limit, setup problem or read failure| X["Command fails with an error"]
    E -->|Skipped rows reported| G["See skipped owners for store inspection"]
```

## Code flow

Scope: Ace command through the read-only active-mode store query.

```mermaid
flowchart TD
    A["StatusCommand.run"] --> B["Validate limit and load masquerade config"]
    B --> C["Borrow the booted runtime store or open the configured store; capture the scan time"]
    C --> D["activeBatch with limit, activeAt and onSkipped"]
    B -->|Invalid input or setup| X["Propagate error"]
    C -->|Store opening or clock fails| X
    D -.->|Lucid reports skipped owner| S["SkippedModeReporter warns once per owner"]
    D -->|Read fails| X
    D --> D2["Validate bounded candidates and filter any expired rows using the same time"]
    D2 -->|Invalid batch or candidate| X
    D2 --> E{"Any modes?"}
    E -->|No| F["Log No active masquerade modes in any namespace"]
    E -->|Yes| G["Render table with namespace, actor, incarnation, target, access and expiry"]
    G --> H{"Returned count equals limit?"}
    H -->|Yes| I["Log first-page limit notice"]
    H -->|No| J["Finish without limit notice"]
    X --> K{"StatusCommand.completed calls logUnavailableErrorCause: unavailable with cause?"}
    K -->|Yes| L["Log message and formatted Cause, return true"]
    K -->|No| M["Return false so Ace renders the error"]
```

**Code references:** [CLI cause handling](../../src/format_error_cause.ts), [StatusCommand](../../commands/status.ts), [active mode query](../../src/active_modes.ts), [Lucid activeBatch](../../src/stores/lucid.ts), [warning formatter](../../src/skipped_mode_reporter.ts), [operations guide](../../docs/guide/operations.md#see-and-end-active-modes).
