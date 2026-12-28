# US-OPS-03 — Expire lapsed modes and prune retained events

As a host operator, I want a scheduled bounded cleanup pass so that expired modes and events beyond the configured retention are removed without adding a package-owned background worker.

**Status:** Operator; the Ace housekeeping command is available when configured. `runtime.prune` is available since v0.15.0.
**Access:** Host operator with scheduler and control-store access.
**Entry:** Schedule `node ace masquerade:prune [--batch-size n]`, or call `runtime.prune({ batchSize?, now? })` on the Masquerade runtime from the host's own periodic work.
**Documentation:** [Schedule recurring cleanup](../../docs/guide/operations.md#schedule-recurring-work), [prune from application code](../../docs/guide/operations.md#prune-from-application-code), [retention scope](../../docs/guide/operations.md#event-retention-and-store-scope).
**Source:** [PruneCommand](../../commands/prune.ts), [MasqueradeRuntime.prune](../../src/integration/runtime.ts), [pruneMasquerade](../../src/prune.ts).
**Coverage:** [Prune command tests](../../tests/prune_command.spec.ts), [prune service tests](../../tests/prune.spec.ts).

## Acceptance criteria

| Option         | Control     | Required/default/conditions                  |
| -------------- | ----------- | -------------------------------------------- |
| `--batch-size` | Number flag | Defaults to 100; safe integer from 1 to 1000 |

- One invocation prunes eligible events first, in batches until one comes back short or for at most 100 batches, and warns that expired events remain if all 100 batches are full, then processes one bounded batch of expired mode rows; compare-and-set protects mode transitions. It clears expired rows to idle rather than deleting the mode rows. Ace exits with code 1 on failure. A housekeeping operation failure produces one diagnostic with the failed phase and confirmed counts, plus a notice if that operation may have committed. Ace uses its usual diagnostic for validation or setup failures.
- Configured event retention applies to every namespace visible through the store; use a scoped store for different retention periods. `host-managed` event retention is not pruned by this command.
- `E_MASQUERADE_PRUNE_PROGRESS` is a progress exception class whose public code is `E_MASQUERADE_UNAVAILABLE`. Counts cover this invocation only. If a phase fails after earlier invalid candidates were skipped, the diagnostic also identifies the first skipped phase.
- Malformed returned candidates, invalid reread rows and rows that cannot advance are skipped while other candidates are processed; the pass then reports a progress failure. The built-in Lucid store filters some unprocessable rows and skips malformed rows within its bounded scan before returning candidates; see [store batch behavior](../REFERENCE.md#configuration-and-persistence). Other read or commit failures stop the pass. No background worker starts automatically; the host must schedule the command or call `runtime.prune`.
- `runtime.prune` runs the same pass with the application's opened store, emitter, logger and retention. It returns `expired`, `eventsDeleted` and `retentionDrained`, and rejects with the same exceptions instead of printing a diagnostic.
- `runtime.prune` takes `batchSize`, with the command's default and range, and `now`, a valid date that replaces the current time for expiry and retention. Both are checked before the store is used.
- A `runtime.prune` pass keeps one store throughout. If that store fails or a commit is uncertain, the next pass or request tries to reopen it, at most once a second; a pass whose reopen fails rejects with `errors.E_MASQUERADE_STORE_UNAVAILABLE`. A skipped row, or input the store refused, does not cause a reopen. The host stops its periodic work before the application terminates.

## User flow

```mermaid
flowchart TD
    A["Host scheduler invokes masquerade:prune"] --> B["Set bounded batch size"]
    P["Host code calls runtime.prune"] --> Q["Same pass; receive the counts or the exception"]
    B --> C["Run bounded event retention and then expire eligible modes"]
    C -->|Pass succeeds| E["See counts for this pass"]
    C -->|Housekeeping operation fails| R["See one diagnostic with phase, confirmed counts and any commit uncertainty"]
    B -->|Argument or setup failure| T["See the usual Ace error"]
    R --> U["Ace exits with code 1"]
    T --> U
```

## Code flow

Scope: one command invocation. `MasqueradeRuntime.prune(options)` enters at `pruneMasquerade` and returns its result or rejects with its exception, without the Ace steps; host recurrence and alerting remain outside the package.

```mermaid
flowchart TD
    A["PruneCommand.run"] --> B["Validate batchSize and load config and services"]
    B --> C["pruneMasquerade(config, dependencies, options)"]
    C --> D["Resolve clock; validate config; use runtimeStoreOpener or openControlStore"]
    B -->|Validation or setup fails| Y["Ace stores the error and sets exit code 1"]
    D -->|Setup fails| Y
    D -->|Retention enabled| E["store.pruneEvents until a short batch, at most 100 batches"]
    D -->|Host-managed retention| F["store.expiredBatch"]
    E -->|Retention succeeds| F
    E -->|Retention fails; deletion may have committed| X["Throw E_MASQUERADE_PRUNE_PROGRESS class with phase, confirmed counts and uncertainty"]
    F -->|Batch fails| X
    F --> G["Read candidate and compare-and-set clear per owner"]
    G --> H["Return expired and eventsDeleted counts and whether retention drained, skipping conflicts"]
    G -->|Malformed candidate or row| M["Continue other candidates; report progress failure after batch"]
    M --> X
    G -->|Other read or commit fails| X
    H --> I["Log result and warn when retention is not drained"]
    X --> Y
    Y --> Z{"PruneCommand.completed sees E_MASQUERADE_PRUNE_PROGRESS or E_MASQUERADE_UNAVAILABLE with cause?"}
    Z -->|Progress| P["Log the progress message including any skippedPhase, and formatted Cause; return true"]
    Z -->|Unavailable with cause| U["logUnavailableErrorCause logs message and formatted Cause; return true"]
    Z -->|No| Q["Return false so Ace renders the error"]
```

**Code references:** [CLI cause handling](../../src/format_error_cause.ts), [PruneCommand](../../commands/prune.ts), [pruneMasquerade](../../src/prune.ts), [schedule guide](../../docs/guide/operations.md#schedule-recurring-work).
