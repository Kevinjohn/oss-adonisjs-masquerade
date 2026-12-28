# Pruning, retention and active modes

The [API entry-point map](https://kevinjohn.github.io/oss-adonisjs-masquerade/reference/index#supported-package-imports) links the command loader
under `@kevinjohn/adonisjs-masquerade/commands` and Lucid store lifecycle and schema exports under the optional
`@kevinjohn/adonisjs-masquerade/stores/lucid` entry point.

Masquerade does not start a background worker. Schedule `masquerade:prune` with the host
application's existing scheduler, or call [`runtime.prune()`](#prune-from-application-code) from the
application's own periodic work, so expired modes and retained audit events are processed over
time.

## What one pass does

Run the Ace command with an optional `--batch-size` number:

```sh
node ace masquerade:prune --batch-size=100
```

The default batch size is `100`; the accepted range is `1` through `1000`. If omitted, the command
uses the default. The batch size bounds each batch. When event retention is configured, a pass
deletes old events in batches of that size until a batch comes back short, for at most 100
batches. When that cap stops it, the command warns that expired audit events remain. A pass then examines one batch of expired-mode candidates; it does not
keep fetching expiry batches until all eligible work is gone. Concurrent changes can also make an
expiry candidate ineligible before it is updated.

Prune, status and stop preserve `errors.E_MASQUERADE_INVALID_STORE` and its field when the resolved
store is missing or lacks a required method, and `errors.E_MASQUERADE_INVALID_CONFIGURATION` when
the store factory rejects its own options. Any other factory failure is operational
`errors.E_MASQUERADE_STORE_UNAVAILABLE` (code `E_MASQUERADE_UNAVAILABLE`) with the original error as
its `cause`. Fix the reported configuration before rerunning a setup failure; check the service or
database when the factory is unavailable.

When a housekeeping operation fails during the pass, Ace exits with code 1 and prints one progress diagnostic with the failed phase and the confirmed counts of expired modes and deleted events. The diagnostic flags any operation that may have committed despite an uncertain acknowledgement. The confirmed counts exclude that operation. Inspect the store before deciding whether to rerun the pass. A later pass can continue from the persisted state.

Ace reports argument or setup failures through its usual error output. Programmatic callers using `Kernel.exec` can read the exception and exit code 1 from the returned command. Match the exception with `instanceof errors.E_MASQUERADE_PRUNE_PROGRESS`. Its message is the progress diagnostic, its `cause` is the failure behind it (or the first skipped row's error when the pass only skipped malformed or unadvanceable rows), and its code remains `E_MASQUERADE_UNAVAILABLE`.

Expired modes are checked during every pass, regardless of event-retention mode. The command
re-reads each candidate and uses a conditional transition, so it will not clear a newer mode. A
business request still enforces expiry when it admits a request; pruning is housekeeping, not the
expiry boundary.

## Prune from application code

`prune` on the Masquerade runtime runs the same pass inside a running application, so a web process
with its own periodic upkeep does not need to run an Ace command:

```ts
import runtime from '@kevinjohn/adonisjs-masquerade/services/main'

const { expired, eventsDeleted, retentionDrained } = await runtime.prune({ batchSize: 100 })
```

`batchSize` has the command's default and range. `now` replaces the current time as the instant
expiry and retention are measured from. Do not pass a future instant: it deletes events early, ends
live modes, and the affected operators cannot start a mode until the clock reaches it. When
`retentionDrained` is false, the pass stopped at its batch cap and more expired audit events may
remain, so run another.

It uses the application's opened store, emitter, logger and configured retention. A failure during
the pass rejects with `errors.E_MASQUERADE_PRUNE_PROGRESS`, which carries `phase`, the confirmed
counts in `completed`, and `indeterminate` when the failed operation may have committed. A
`batchSize` out of range rejects with `InvalidArgumentsException`, and an invalid `now` with
`errors.E_MASQUERADE_CLOCK_INVALID`. A store without the prune methods rejects with
`errors.E_MASQUERADE_INVALID_STORE`.

After a store failure, the next pass or request tries to reopen the store, at most once a second. A
pass whose reopen fails rejects with `errors.E_MASQUERADE_STORE_UNAVAILABLE` and has done no work.

Stop your periodic work before the application terminates. A pass started during shutdown can open
the store's connection again.

## Schedule recurring work

For example, a host using cron could run a pass every 15 minutes:

```text
*/15 * * * * cd /srv/my-app && /usr/bin/node ace masquerade:prune --batch-size=100
```

This is an example only. Adjust the working directory, Node path, cadence and batch size for the
deployment. Use the host's scheduler to prevent overlapping runs, or choose an interval longer than
the command's normal run time. Start with a modest batch, then adjust based on the database's
available capacity, write load, number of expired modes and event volume. A larger batch can reduce
the time needed to catch up while increasing work per invocation; a shorter interval gives the
store more frequent opportunities to make progress.

The command writes a log line such as `Expired 12 mode(s); deleted 100 event(s).` Use those counts
to follow work completed by each run. If event deletions repeatedly reach the configured batch
size, or expiry work stays near the limit, review the host's database for eligible work and consider
increasing capacity or running passes more often. The package does not expose a backlog query or
backlog metric; any database monitoring or alerting is host-owned.

## Event retention and store scope

Configure one of these retention modes:

- `retention: { days: n }` deletes audit events older than `n` days, up to 100 batches per pass.
- `retention: 'host-managed'` leaves event deletion to the host. Pruning still expires due modes.

One retention setting applies to all validated namespaces visible through the supplied store. The
prune command is global to that store; it does not restrict cleanup to the authority namespace in
the current Masquerade configuration. Give identity domains that need different event-retention
policies separately scoped stores. The Lucid expiry scan excludes rows it cannot advance and
looks past malformed rows within a limit of 1,000 scanned rows. It logs a diagnostic for malformed
rows. If a custom store returns a malformed candidate or row, prune processes the remaining batch
and reports incomplete progress.

Idle owner rows are retained, including rows for owners with no active mode. They preserve the
revision and nonce needed to keep earlier context tokens stale; pruning never deletes them.

## Erase an owner's mode row

Owner erasure is a host-operated SQL task, not a package API. To remove a retired account
incarnation's mode row, bind the namespace, actor ID and incarnation as query parameters:

```sql
DELETE FROM masquerade_modes
WHERE authority_namespace = ?
  AND actor_id = ?
  AND actor_incarnation = ?;
```

The `?` markers are placeholders, not values to replace in the SQL string. Bind the three values
through the database driver's parameter API; placeholder syntax differs by driver. Before execution,
verify the table, column and parameter syntax against the installed schema and database. Apply the
host's event-retention or erasure policy to matching audit events separately. Do not delete idle
owner rows as routine pruning.

## See and end active modes

`masquerade:status` lists active modes across every namespace visible through the configured store:
namespace, operator ID and incarnation, target, access level and deadline. The start reason stays in
the audit ledger and is not printed. The built-in stores apply the limit after filtering out expired
rows at the time the scan starts.

```sh
node ace masquerade:status --limit=50
```

`masquerade:stop` ends a mode from the server, for example after a mistaken start or when an
operator account may be compromised:

```sh
node ace masquerade:stop --actor=42
node ace masquerade:stop --actor=42 --namespace=other-app --incarnation=inc-1
node ace masquerade:stop --all
```

- `--actor` ends that operator's mode in the configured namespace (or in `--namespace` when passed).
  The incarnation comes from the authority (`incarnation: 'id'` uses the ID). For a deleted or reused
  account, pass `--incarnation` with the value `masquerade:status` prints.
- `--namespace` targets an authority namespace other than the configured one; it applies only with
  `--actor` and requires `--incarnation` with the value `masquerade:status` prints so the command
  does not look up the account in the wrong authority.
- `--all` ends every active mode in every namespace visible through the store. It asks for
  confirmation (`End every active mode in every namespace?`); pass `--force` in scripts. It
  processes active modes in batches until it reads an empty batch, a batch makes no progress, or it
  processes 100 batches. If the scan remains incomplete, the command reports the stopped count and
  asks you to run it again; it does not claim that all modes were stopped. If the store fails during
  the scan, the command exits unsuccessfully and reports the failure phase, the number of confirmed
  stops and any expired modes it cleared. A transition that may have committed is reported separately
  for both single-actor and bulk stops and excluded from that count.
- With Lucid, status and bulk stop warn with the namespace, actor ID and incarnation for skipped
  malformed or revision-exhausted rows. A binary key component is shown as a `blobHex` value.
  Inspect those rows in the control store. They remain
  active in storage and are excluded from the stopped and expired counts.
- Each stop re-reads the row and uses a conditional transition, and writes one `invalidated`
  event with the outcome code `operator_stopped`. If the operator stops the mode at the same time,
  one transition wins and one event is written. A mode already past its deadline is recorded as
  `expired`, as prune records it, and is counted separately from stopped modes. Policy is not called. With
  `--actor` and no `--incarnation`, the authority loads the operator's account to find the
  incarnation, which runs the host's `securityStamp` and `isActive` callbacks; a callback that
  throws fails the command, and an account the authority does not return is reported as unknown.
- The operator's next request sees no active mode and must use the new context token. The command
  does not sign anyone out; to revoke the operator's sessions, advance their security stamp and
  use the host's own session controls.
