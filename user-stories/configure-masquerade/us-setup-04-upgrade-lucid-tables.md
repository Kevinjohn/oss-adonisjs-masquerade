# US-SETUP-04 — Upgrade the pre-0.12 Lucid tables

As an application maintainer, I want to upgrade an existing Masquerade database so that I can use the current Lucid store and keep the existing mode rows and transition ledger.

**Status:** Operator.
**Access:** Application maintainer with permission to deploy Lucid migrations on SQLite or PostgreSQL.
**Entry:** Create a host migration that extends `UpgradeMasqueradeTablesV1` from `@kevinjohn/adonisjs-masquerade/stores/lucid`, then run the host's Lucid migrations.
**Documentation:** [Upgrade tables created before 0.12](../../docs/guide/setup.md#upgrade-tables-created-before-012).
**Source:** [Upgrade migration](../../src/stores/lucid_upgrade.ts), [Lucid export](../../src/stores/lucid.ts).
**Coverage:** [Lucid upgrade tests](../../tests/lucid_upgrade.spec.ts).

## Acceptance criteria

- The migration takes no Masquerade options. It inspects the fixed `masquerade_modes` and `masquerade_events` tables on the migration connection. Missing tables and unsupported dialects give an explicit error. Tables already at the required shape need no write.
- The migration preserves mode rows and audit events. It clears an ended idle row's old `mode_id` and records its fingerprint, clears the mode ID from legacy `control_noop` events, and installs the missing lifecycle constraints. Existing active rows keep their mode IDs.
- The migration names new constraints that existing rows would violate. On SQLite, it also names dependencies that would break or be lost on the tables it must rebuild, including referencing views, triggers or foreign keys, unexpected indexes and extra columns. Resolve the named issue before running the migration again.
- Both tables are upgraded inside the same transaction. SQLite rebuilds affected tables and PostgreSQL updates them in place. The migration has no schema reversal.

## User flow

```mermaid
flowchart TD
    A["Add the upgrade migration to the existing host"] --> B["Run the host's Lucid migrations"]
    B --> C{"What does the migration find?"}
    C -->|Already current| D["Finish without changing either table"]
    C -->|Legacy tables accepted| E["Continue with the current store and retained records"]
    C -->|Named schema or data refusal| F["Review the reported problem before retrying"]
    F --> B
```

## Code flow

Scope covers the Lucid migration callback through both tables' transaction.

```mermaid
flowchart TD
    A["UpgradeMasqueradeTablesV1.up defers upgradeTables"] --> B{"SQLite or PostgreSQL?"}
    B -->|No| X["Raise InvalidArgumentsException"]
    B -->|Yes| C["Reuse the migration transaction or open one shared transaction"]
    C --> D["upgradeInTransaction reads both table shapes and missing checks"]
    D -->|Missing table| R["Raise the diagnostic; no schema change"]
    D -->|Both current| N["Return without writes"]
    D -->|Upgrade needed| E{"SQLite rebuild has dependencies, or projected rows violate missing checks?"}
    E -->|Yes| R
    E -->|No, SQLite| F["Upgrade modes then events; rebuild and copy each affected table"]
    E -->|No, PostgreSQL| G["Upgrade modes then events in place; transform affected rows and install missing checks"]
    F --> H["Both table changes succeed within the shared transaction"]
    G --> H
    F -->|Write fails| K["Propagate error for transaction rollback"]
    G -->|Write fails| K
```

**Code references:** [Migration and dialect checks](../../src/stores/lucid_upgrade.ts), [Lifecycle checks](../../src/stores/lucid_table_checks.ts), [Mode fingerprint](../../src/transition_validation.ts).
