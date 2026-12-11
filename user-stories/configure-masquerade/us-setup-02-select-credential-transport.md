# US-SETUP-02 — Select the credential transport for each route

As an application developer, I want to bind each effective guard to the intended native credential so that a request carrying both a cookie and a bearer token resolves the correct actor.

**Status:** Current under the stated integration.
**Access:** Application developer
**Entry:** Host auth configuration and native adapter registration.
**Documentation:** [Access tokens](../../docs/guide/access-tokens.md).
**Source:** [Runtime](../../src/integration/runtime_builder.ts), [Route selection](../../src/integration/route_guard_selection.ts).
**Coverage:** [Live guard configuration](../../tests/runtime_guard_configuration.spec.ts), [Route selection](../../tests/route_guard_selection.spec.ts).

## Acceptance criteria

- Register the primary raw guard and a matching adapter for each integrated raw transport. Configure an effective default guard. A missing raw factory, unbound effective factory, missing effective transport metadata or a mismatch between declared driver names fails configuration.
- `nativeAuthorities(primary, additional)` requires unique raw guard names and the exact same authority object for each additional adapter; nested compositions are refused. A standalone token authority accepts its own namespace, incarnation, stamp and active checks, or it can share an existing authority. [Native composition](../../src/native/native_authorities.ts), [token authority](../../src/native/access_tokens_authority.ts)
- On an effective route the runtime constructs the selected guards with the live request and compares both driver names before authenticating the actor or reading the store. A cross-wired factory fails with `E_MASQUERADE_UNAVAILABLE`.
- The Account Kit 0.17.4 raw session guard reports `driverName: 'session'` and can be wrapped by the effective session guard. An adapter can omit its driver declaration at boot; live guards must still match. [Session guard coverage](../../tests/effective_session_guard.spec.ts#L330)
- On the token route the token adapter supplies the actor even if a different actor has a session cookie. Unrelated raw guards can still serve native routes. An ambiguous or unbound raw selection cannot enter the Masquerade service.

The public factories accept the following inputs; none authenticates a request at registration time.

| Factory                                       | Required inputs and omission behavior                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effectiveSessionGuard(raw)`                  | Required raw guard config provider. It derives the primary raw guard name from configured/native authority; raw and effective names must differ.                                                                                                                                                                                                                                                                                                                 |
| `effectiveAccessTokensGuard(raw, { guard })`  | Required raw token guard provider and explicit nonempty raw guard name; raw and effective names must differ.                                                                                                                                                                                                                                                                                                                                                     |
| `sessionAuthority(options)`                   | Required `namespace`, `guard`, shared `provider`, `incarnation` (`id` or callback), `securityStamp(user)`, `isActive(user)`. Authentication reads the provider wrapper's `getId()`; inspection uses `findById`, `getOriginal`, active flag and stamp.                                                                                                                                                                                                            |
| `accessTokensAuthority(options)`              | Required `guard`, `provider`, nonblank `ability` (at most 128 bytes) and either `authority` or all standalone namespace/incarnation/stamp/active settings. Mixing shared authority with standalone keys is rejected, even when a supplied key is undefined.                                                                                                                                                                                                      |
| `nativeAuthorities(primary, additional = [])` | Required primary adapter; optional adapter array defaults empty. Additional adapters must share the exact authority object and unique raw names.                                                                                                                                                                                                                                                                                                                 |
| `accountKitAuthority(options)`                | Required `namespace`, `incarnation`, `kit()`, shared `provider`, and `managedGuard` with `name`, `strategy` and `current(ctx)`. Token strategy requires `ability`; session strategy refuses a supplied ability. The managed current callback supplies `userId` and transport credential reference (`sessionHandle` or `tokenId`, with optional revision); the package passes that object to Account Kit `authentication.current`. Account Kit owns its validity. |

Namespace/account bounds and configuration validation are shared in [REFERENCE](../REFERENCE.md#configuration-and-persistence). A safe integer, bigint or string provider ID becomes a bounded canonical string; Account Kit additionally requires the provider, managed input and current account IDs to agree. The optional driver declaration on custom adapters can defer boot comparison, but never live driver checking on effective routes.

## User flow

```mermaid
flowchart TD
    A["Register guard pair"] --> Q{"Registration valid?"}
    Q -->|No| R["Correct guard configuration"]
    Q -->|Yes| B["Call an effective route with credentials"]
    B --> C["Use only the selected transport or receive refusal"]
```

## Code flow

```mermaid
flowchart TD
    P["resolveRuntimeConfiguration checks registered guards and declared transport metadata"] --> V{"Valid wiring?"}
    V -->|No| W["Fail boot"]
    V -->|Yes| A["runtime.selectGuard on live request"]
    A --> Q{"Route guard selection?"}
    Q -->|Invalid| R["Log the reason once per request and fail unavailable"]
    Q -->|Ambiguous or no raw adapter| R2["Refuse service authentication"]
    Q -->|Yes, effective| B["Verify both live driver names"]
    Q -->|Yes, raw or primary raw fallback| C["Authenticate actor through adapter"]
    B --> S{"Facades and native guards construct with matching live drivers?"}
    S -->|Yes| C
    S -->|No| R2
    C -->|Authentication or token ability fails| R2
    C -->|Authenticated| T["Return actor subject to the calling status, control or admission flow"]
```

**Code references:** [Runtime validation and request authentication](../../src/integration/runtime_builder.ts#L71), [route selection](../../src/integration/route_guard_selection.ts#L23), [Kit session guard](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/2de2db24364ef5bbbd4acd5e842b28fece2358d6/src/auth/session_guard.ts#L52-L54).
