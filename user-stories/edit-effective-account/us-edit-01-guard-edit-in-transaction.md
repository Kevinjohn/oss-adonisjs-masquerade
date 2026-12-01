# US-EDIT-01 — Guard a support edit in its database transaction

As an application developer, I want to recheck an admitted support edit in the transaction that writes it so that a mode that ended or lost eligibility before the check cannot authorise the write.

**Status:** Current in source for handlers that opt in and supply a compatible store and authority. The guard APIs are unreleased and require a [build from the current checkout](../../docs/guide/setup.md#generate-the-starter-files) beyond `v0.10.0`.
**Access:** Application developer wiring an authorised edit-mode handler, with transaction-aware account inspection and a store that supports locking reads.
**Entry:** Inside the host's write transaction, after [effective-route admission and target authorisation](us-actor-03-edit-effective-account.md), call `runtime.service.assertActiveInTransaction(ctx, trx)` immediately before the write.
**Documentation:** [Guard an irreversible edit](../../docs/guide/usage.md#guard-an-irreversible-edit), [transaction-time edit checks](../../docs/guide/security.md#transaction-time-edit-checks), [custom store contract](../../docs/guide/custom-stores.md#contract).
**Source:** [Service method](../../src/types.ts#L417), [guard](../../src/service.ts#L623), [Lucid locking read](../../src/stores/lucid.ts#L137), [native authority hook](../../src/native/account_authority.ts#L47).
**Coverage:** [Transaction admission tests](../../tests/transaction_admission.spec.ts).

## Acceptance criteria

- Pass the same request object that was admitted in edit mode and the live transaction that will perform the business write. With Lucid, use the control store's configured write connection. A custom store must supply `readForUpdate(owner, transaction)`.
- Provide `findByIdInTransaction(id, transaction)` for the native session or standalone access-token authority, or `inspectAccountInTransaction(id, transaction)` for a custom authority. An access-token adapter with a shared `authority` obtains inspection from that authority. Only standalone token adapters accept the direct lookup option. The built-in Account Kit authority lacks transaction-bound inspection, so the guard returns `E_MASQUERADE_UNAVAILABLE` when it reaches the hook check after a valid matching active row and revision check.
- Use the supplied transaction for same-database reads in inspection and policy. Native `isActive` and `securityStamp` receive it as their second argument. `canMasquerade` and `canEdit` receive `{ actor, target, transaction }`; optional `canUseRequest` also receives `request`. PostgreSQL locks the mode owner row, and SQLite takes a write reservation. On PostgreSQL, the host owns any additional locks needed to serialise account or policy changes with the write.
- Missing, unfinished or idle admission, a stopped or replaced mode, expiry, ineligible accounts, changed security stamps or revoked global support or edit permission return `E_MASQUERADE_CONTEXT_CHANGED`. View admission returns `E_MASQUERADE_ACTION_BLOCKED`. Request-local denial returns `E_MASQUERADE_NOT_ALLOWED`. Unsupported store or authority capabilities, invalid Lucid transactions, lock failures, malformed locked rows, exhausted revisions and authority or policy exceptions return `E_MASQUERADE_UNAVAILABLE`.
- On success, the host writes and commits using the same transaction. Let any refusal escape the transaction callback so Lucid rolls it back. The guard preserves the cached admission and records no mode transition or audit event. After a context change, refresh and ask the actor to submit a fresh action.

## User flow

```mermaid
flowchart TD
    A["Developer adds the write-time check and transaction-aware integrations"] --> B["Support actor submits an allowed customer edit"]
    B --> C{"Route and customer authorisation pass?"}
    C -->|No| D["Refuse the request"]
    C -->|Yes| E{"Mode still qualifies at the write-time check?"}
    E -->|Yes| F["Application saves the edit in the checked transaction"]
    E -->|Context changed| G["Abort transaction; refresh context and ask for a fresh action"]
    E -->|Other refusal| H["Abort transaction and surface the refusal"]
```

## Code flow

The flow starts in the illustrative host helper `resolveTicket` after the shared HTTP checks. The host owns the transaction, business write and response.

```mermaid
flowchart TD
    A["Authorised handler calls the illustrative host resolveTicket helper"] --> B["Host opens transaction on the store write connection and calls assertActiveInTransaction(ctx, trx)"]
    B --> C{"Completed edit admission cached for ctx?"}
    C -->|Missing, pending, idle or view| R["Propagate guard error out of callback; Lucid rolls back"]
    C -->|Yes| D["Store readForUpdate reloads owner row in trx"]
    D -->|Lucid PostgreSQL| P["Read owner row with FOR UPDATE"]
    D -->|Lucid SQLite| S["Reserve database writer, then read owner row"]
    D -->|Custom store| T["Read under store's transaction lock"]
    P --> V{"Locked read succeeds and row is valid or absent?"}
    S --> V
    T --> V
    D -->|Unsupported store or transaction| U["Throw E_MASQUERADE_UNAVAILABLE"]
    V -->|No| U
    V -->|Yes| M{"Active row matches admitted edit mode, target and context token?"}
    M -->|No| R
    M -->|Yes| I{"Revision can advance and inspectAccountInTransaction exists?"}
    I -->|No| U
    U --> R
    I -->|Yes| K["#checkActiveAdmission checks expiry, account eligibility, stamps and policy on trx"]
    K -->|Failed or refused| R
    K -->|Checks pass| J{"Final expiry check passes?"}
    J -->|No| R
    J -->|Yes| W["Host writes using trx; Lucid commits on success"]
```

**Code references:** [Host transaction recipe](../../docs/guide/usage.md#guard-an-irreversible-edit), [admission cache and guard](../../src/service.ts#L623), [shared eligibility and policy checks](../../src/service.ts#L710), [Lucid transaction validation and locking](../../src/stores/lucid.ts#L137), [native snapshot construction](../../src/native/account_authority.ts#L47).
