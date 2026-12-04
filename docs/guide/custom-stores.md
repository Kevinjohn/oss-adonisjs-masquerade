# Custom control stores

The [`API entry-point map`](https://kevinjohn.github.io/oss-adonisjs-masquerade/reference/index#supported-package-imports) links the
`ControlStore` contract under `@kevinjohn/adonisjs-masquerade/types`, the built-in adapter under the optional
`@kevinjohn/adonisjs-masquerade/stores/lucid` path, and the conformance helper under
`@kevinjohn/adonisjs-masquerade/testing`.

Masquerade stores one mode per owner and appends an audit event for each committed transition. The public `ControlStore` type is exported from `@kevinjohn/adonisjs-masquerade/types`; a reusable behavioural suite is exported from `@kevinjohn/adonisjs-masquerade/testing`.

An application that serves requests through a separate store can implement `RequestControlStore`: `read`, `compareAndSet`, and `recordControlOutcome`. Supply it through `MasqueradeConfig.store` without a cast. The service checks these request capabilities at creation. The operator listing, stop, and prune commands check their additional store capabilities when invoked. A full `ControlStore` still satisfies the configuration type and remains the contract for the conformance suite. Test-only stores are rejected outside the test environment.

## Contract

The owner key is the complete tuple `(namespace, actorId, actorIncarnation)`. Treat all three values as part of every read, uniqueness constraint, comparison, and event projection. An account ID reused for a new account lifetime has a different owner key when its incarnation changes.

`activeAt` is a canonical UTC instant. Existing adapters that only accept `limit` still work,
but expired rows can consume their listing slots. When an adapter skips a malformed or
revision-exhausted row during a scan, it can call `onSkipped(owner)` so the operator sees
the affected owner. Use quoted-text components as strings and pass binary components as
`{ blobHex: string }` to preserve their values. Operational failures should reject the batch.

An active mode row has a mode ID and `'view'` or `'edit'` access. An idle row uses `null` for both.
Transition events carry the active mode ID, target, target incarnation, and access. A denied start
can carry the bounded target ID and access from the request. An idle control outcome carries no mode ID.

| Operation                                     | Required behaviour                                                                                                                                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read(owner)`                                 | Return an independent snapshot for the complete owner key, or `null` as authoritative absence. Mutating a returned object must not mutate stored state.                                                   |
| `compareAndSet(input)`                        | Compare `expected` with the current revision (`null` means no row), and atomically commit `next` plus its matching event. A failed comparison returns `conflict` and changes neither.                     |
| `recordControlOutcome(event)`                 | Append a required denial or no-op event without creating, replacing, or changing the revision of a mode row. A write failure rejects.                                                                     |
| `expiredBatch({ now, limit })`                | Return at most `limit` expired active row snapshots. Expiry cleanup re-reads each candidate and uses CAS, so a stale batch cannot clear a newer mode.                                                     |
| `activeBatch({ limit, activeAt, onSkipped })` | Return at most `limit` active row snapshots, oldest `updatedAt` first. With `activeAt`, filter for `expiresAt > activeAt` before limiting. Bulk stop omits `activeAt` so it can clear lapsed active rows. |
| `pruneEvents({ before, limit })`              | Delete at most `limit` events strictly older than `before`; do not delete mode rows, including idle rows.                                                                                                 |

`compareAndSet` accepts a `TransitionEvent` (`started`, `stopped`, `expired`, or `invalidated`).
`recordControlOutcome` accepts a `ControlOutcomeEvent` (`start_denied`, `stop_denied`, or `control_noop`).
Persisted audit rows still use `AuditEvent` because the table contains both event groups.

For the optional [edit transaction guard](usage.md#guard-an-irreversible-edit), implement
`readForUpdate(owner, transaction)`. Validate that the supplied transaction belongs to the store's
write database. Reload the existing owner row under a database lock that prevents changes to
that row until the transaction ends. Return `null` if there is no row and reject unsupported
transactions or lock failures. The host owns the transaction and the store performs no transition
or audit write during this read. Ordinary request admission requires only `read`.

A start creates an active row from absence or idle. A stop, expiry or invalidation takes an active
row to idle. The row and event advance one revision from the expected revision, rotate the nonce,
and share the same timestamp and transition ID. The timestamp may equal the previous update time.
A new start uses a new mode ID and cannot reuse the immediately preceding mode ID. Keep a
private fingerprint in idle storage so this check survives audit retention. The end event keeps
the active row's ID and target projection. The public idle row clears those fields and does not expose the fingerprint. Only a start can carry a reason. Validate each incoming
row and event and reject malformed stored rows before using them.

`applied` means the row and event committed together. `conflict` means the expected revision did not match and this attempt did not commit. `indeterminate` means the commit acknowledgement was lost and the transaction may have committed; preserve and return its transition ID. The caller reports the operation as unavailable and recovers through status. Never turn an uncertain result into a definite failure or retry it as if nothing committed.

Denials and no-ops inside the control-audit boundary append their event while leaving row and revision unchanged. Transitions, including expiry and invalidation, advance the revision and append the corresponding event atomically. Event pruning is bounded and does not undo those row/event agreements for retained events. Idle rows retain their revision and nonce; pruning them could make an old context token valid again.

## Implementing the boundary

The interface is small, but each method needs database-level semantics. A typical adapter uses a unique constraint over the owner tuple, a transaction for the conditional row write and event insert, and driver-aware handling for a commit whose acknowledgement is uncertain. This outline shows where the checks belong; adapt it to your database and keep the operation atomic:

```ts
import type {
  CompareAndSetInput,
  ControlOutcomeEvent,
  ControlStore,
  OwnerKey,
} from '@kevinjohn/adonisjs-masquerade/types'

export class DatabaseControlStore implements ControlStore {
  async read(owner: OwnerKey) {
    // Select by namespace, actorId, and actorIncarnation; decode and validate;
    // return a detached snapshot or null.
  }

  async compareAndSet(input: CompareAndSetInput) {
    // In one transaction: validate input and projection, conditionally insert/update
    // against input.expected, then append input.event. Roll back on any definite failure.
    // Return conflict when the revision predicate loses; return indeterminate only
    // when commit may have succeeded but its acknowledgement is unknown.
  }

  async recordControlOutcome(event: ControlOutcomeEvent) {
    // Validate and append the event without changing a mode row.
  }

  async expiredBatch({ now, limit }) {
    // Return at most limit detached expired-active snapshots.
  }

  async activeBatch({ limit, activeAt, onSkipped }) {
    // When activeAt is provided, filter for expiresAt > activeAt before limiting.
    // Report skipped owners with onSkipped?.(owner).
    // Return at most limit detached active snapshots, oldest update first.
  }

  async pruneEvents({ before, limit }) {
    // Delete at most limit events with at < before; leave every mode row intact.
  }
}
```

The method bodies are adapter-specific. For example, a local mutex cannot coordinate separate processes or database connections, and a read followed by an unconditional write is not compare-and-set. Enforce the owner uniqueness and revision predicate in the database transaction that also inserts the event.

## Run the conformance suite

Add a test that supplies a newly created, isolated store each time. For a SQL adapter, create a fresh schema/database or clear and migrate a dedicated test database before returning the store; do not point concurrent test runs at shared tables.

```ts
import { test } from '@japa/runner'
import { controlStoreConformance } from '@kevinjohn/adonisjs-masquerade/testing'
import { createTestDatabase, migrateTestDatabase } from './helpers/database.js'
import { DatabaseControlStore } from '../app/stores/database_control_store.js'

test('database store satisfies the ControlStore contract', async () => {
  await controlStoreConformance.assert(async () => {
    const db = await createTestDatabase()
    await migrateTestDatabase(db)
    return new DatabaseControlStore(db)
  })
})
```

Replace the fixture helpers and adapter import with your application's equivalents. The factory is called once per suite run and must return a clean, isolated store. The exported `MemoryControlStore` is useful for tests, but it is an in-process test utility (`testOnly: true`), not a production persistence choice. Its direct malformed-input validation is not a promise that every malformed input is handled identically by a production adapter; implement canonical validation at your adapter boundary.

The conformance suite checks observable contract behaviour, including owner isolation, detached reads, competing CAS calls, revision/event agreement, control outcomes, expiry and active snapshots (including `activeAt`), and bounded pruning.

Two optional hooks in the second argument enable store-specific cases. `seed(store, row)` persists a row exactly as given, without validation; the suite then checks that `activeBatch` skips a revision-exhausted row and a malformed row without spending a slot and reports each owner through `onSkipped`. `transaction(store, run)` runs `run` inside a write transaction your store accepts; the suite then checks `readForUpdate` inside it. A store that implements `readForUpdate` must reject an object that is not a transaction, with or without the hook.

````ts
await controlStoreConformance.assert(async () => store, {
  seed: async (_store, row) => {
    await db.table('masquerade_modes').insert(toRecord(row))
  },
  transaction: (_store, run) => db.transaction((trx) => run(trx)),
})
``` A pass does not establish database isolation or behaviour under independent connections. Add adapter-level tests for the database guarantees your implementation relies on, at least:

- simultaneous CAS through independent connections, including insert-if-absent and update races, with exactly one winner and its event;
- transaction rollback when row or event writes fail, including duplicate-event and constraint failures;
- driver-specific busy, deadlock, retry and commit-acknowledgement failure behaviour, proving that safe retries retain the same transition ID and uncertain commits return `indeterminate`;
- concurrent expiry cleanup and start/stop so an old batch cannot clear a newer mode;
- any database-specific row decoding and revision limits, such as safe parsing of PostgreSQL `BIGINT` values.

The built-in Lucid adapter's SQLite and PostgreSQL tests show some of these supplemental checks: CAS races across connections, operator stop races, rollback and commit failures, and `BIGINT` parsing. Its expiry and prune races are tested only on the memory store. The conformance suite alone cannot replace tests against your chosen database and driver.
````
