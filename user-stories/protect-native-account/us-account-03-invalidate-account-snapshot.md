# US-ACCOUNT-03 — End support when an account or its permissions change

As a host policy owner, I want to invalidate a support mode when either account ceases to qualify so that an old selection cannot authorise fresh business work.

**Status:** Current under the stated integration.
**Access:** Host policy owner
**Entry:** Native or custom authority inspectAccount and active business admission.
**Documentation:** [Custom authorities](../../docs/guide/custom-authorities.md).
**Source:** [Inspection contract](../../src/types.ts), [Service](../../src/service.ts), [Stamp selector](../../src/native/stamp_from.ts).
**Coverage:** [Admission](../../tests/core_admission.spec.ts), [Failure handling](../../tests/core_failures.spec.ts), [Stamp selector tests](../../tests/stamp_from.spec.ts).

## Acceptance criteria

- Supply the current subject, incarnation, boolean active flag and security stamp in the inspection snapshot. `stampFrom(select)` requires a nonempty array of well-formed strings, finite numbers, booleans, bigints or null; undefined and objects (including dates) are refused. It hashes typed, byte-length-delimited fields, distinguishing null, number/string and negative zero. Core hashes the inspected nonempty bounded security stamp before storage and comparison.
- A changed stamp or incarnation in the inspected snapshot, inactive or missing account, revoked global permission, or revoked edit permission for an edit mode prevents the triggering request and clears the selection upon a successful transition. A newly authenticated actor incarnation uses a different owner key and cannot inherit the prior mode. With no row for the new owner, the idle context token uses a digest of the authority namespace, actor ID and incarnation. Covered unsafe requests with a stale mode token are rejected under context enforcement. View admission does not call canEdit.
- For the Account Kit authority, `inspectAccountAccess` receives `{ userId, requireActive: true }`; its account revision supplies the security stamp. Actor authentication separately compares the managed credential, Account Kit current account and provider IDs. Access-token integration also checks the configured ability. [Account Kit authority](../../src/account_kit/authority.ts)
- On active admission, `canMasquerade` and `canEdit` receive `{ actor, target }`, without the original request or reason; optional `canUseRequest` receives `{ actor, target, request }`. The host owns these decisions.
- An authority or policy exception returns unavailable and preserves the selection. A credential or request-local denial also prevents the request while preserving the selection. Repeated admission in one request retains its first decision.
- An [opted-in write-time edit check](../edit-effective-account/us-edit-01-guard-edit-in-transaction.md) can refuse a write after admission. Ordinary admission records account and policy invalidations and can also record expiry. Scheduled pruning records expiry and does not inspect account eligibility or policy.

## User flow

```mermaid
flowchart TD
    A["Account or permission changes"] --> B["Actor attempts the next protected action"]
    B --> C{"What does fresh admission find?"}
    C -->|Account or global policy invalidation, or expiry| D{"Can the request confirm that it cleared the mode?"}
    D -->|Yes| G["Refuse triggering work and return to idle"]
    D -->|Conflict, unavailable or unconfirmed commit| H["Refuse triggering work and refresh authoritative status"]
    C -->|Credential, request policy or other pre-transition failure| J["Refuse the request without clearing the mode"]
    C -->|Renewed actor incarnation| K["Resolve the new owner's mode; any previous selection stays with its original owner"]
    C -->|Current selection remains eligible| E["Continue normal request checks"]
    K --> L["Use current context for the new owner; stale mode context is refused under enforcement"]
```

## Code flow

```mermaid
flowchart TD
    S["runtime.admit calls MasqueradeService[admitOnce]; resolve and resolveView use #observeAdmission"] --> T{"Admission cached for this request?"}
    T -->|Yes| M["Reuse admission outcome"]
    T -->|No| A["#admit calls #authenticateActor and validates subject"]
    A -->|Credential failure or invalid subject| R0["Propagate refusal before reading mode state"]
    A -->|Success| A1["Build owner key from namespace, actor ID and incarnation; read and validate its row"]
    A1 -->|Read fails or row invalid| U
    A1 -->|Valid row or no row| A3{"advanceRevision succeeds?"}
    A3 -->|No, exhausted revision| U
    A3 -->|Yes| A2{"Active row for this owner?"}
    A2 -->|No| N["Admit actor; if row is absent build idle token from owner digest"]
    A2 -->|Yes| P{"Expired?"}
    P -->|Yes| X["Attempt expiry through shared commitTransition"]
    X -->|Applied| X1["Cache resulting idle view; reject with CONTEXT_CHANGED"]
    X -->|Conflict, unavailable or unknown commit| X2["Propagate failure; inspect authoritative status"]
    P -->|No| B["Inspect both snapshots"]
    B --> Q{"Accounts eligible, stamps match, and global policies approve?"}
    Q -->|No| C["Attempt invalidation through shared commitTransition"]
    C -->|Applied| X1
    C -->|Conflict, unavailable or unknown commit| X2
    Q -->|Yes| D["Check request-local policy"]
    D --> E{"Allowed?"}
    E -->|Yes| E2{"Still unexpired after policy checks?"}
    E2 -->|No| X
    E2 -->|Yes| F["Admit target"]
    E -->|No| R["Refuse current request; preserve mode"]
    B -->|Inspection exception| U["Return unavailable; preserve mode"]
    Q -->|Invalid stamp or global policy exception| U
    D -->|Request policy exception| U
```

`resolve` returns the admitted context and preserves the cached rejection. `resolveView` alone may recover the cached idle projection after this request successfully invalidated or expired the mode; it does not retry admission or allow the original business request. Both methods propagate other failures. [Shared persistence handoff](../REFERENCE.md#configuration-and-persistence).

**Code references:** [Admission and invalidation](../../src/service.ts#L745), [runtime admission](../../src/integration/runtime_builder.ts#L285), [authority stamp selector](../../src/native/stamp_from.ts), [owner-bound context token](../../src/context_token.ts), [scheduled expiry](../../src/prune.ts).
