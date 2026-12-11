# US-OPS-05 — Erase a retired owner's mode row

As a host operator handling account erasure, I want to remove the mode row for the retired account incarnation so that erasure applies to the intended owner.

**Status:** Operator; host-owned database operation.
**Access:** Host operator authorised to perform account erasure on the configured database.
**Entry:** Use the host's parameterised database operation for owner erasure after the incarnation is retired.
**Documentation:** [Erase an owner's mode row](../../docs/guide/operations.md#erase-an-owners-mode-row).
**Source:** [Owner erasure decision](../../docs/maintainers/design/spec-masquerade.md#10-operational-limits-and-retention), [Lucid owner key](../../src/stores/lucid_modes_table.ts), [separate events table](../../src/stores/lucid_events_table.ts).

## Acceptance criteria

- Bind all three required values: `authority_namespace`, `actor_id` and `actor_incarnation`. Use the host database driver's parameter syntax. The compound primary key identifies one row even if the actor ID has been reused.
- The host's delete affects only the matching retired owner's mode row. An already absent row yields no affected row. The host checks and handles the database result.
- Apply the host's event-retention or erasure policy to the audit ledger separately. Routine pruning keeps idle rows and does not perform owner erasure.

## User flow

```mermaid
flowchart TD
    A["Confirm the retired account incarnation and erasure authority"] --> B["Run the host's database operation for that owner"]
    B -->|Deleted or already absent| C["Handle matching audit events separately under host policy"]
    B -->|Database reports failure| D["Inspect the host database result before continuing"]
```

## Code flow

Scope starts at the documented host SQL handoff. Erasure has no shipped Masquerade API or command.

```mermaid
flowchart TD
    A["Host binds namespace, actor ID and incarnation to the documented DELETE"] --> B["Database matches the compound key on masquerade_modes"]
    B -->|One row| C["Delete the matching mode row and return the database result"]
    B -->|No match| D["Return zero affected rows"]
    B -->|Database error| X["Return driver error to host"]
    C --> E["Host owns the next step for the separate masquerade_events table"]
    D --> E
```

**Code references:** [Host SQL entry](../../docs/guide/operations.md#erase-an-owners-mode-row), [mode table key](../../src/stores/lucid_modes_table.ts), [ledger table](../../src/stores/lucid_events_table.ts), [prune boundary](../../src/prune.ts).
