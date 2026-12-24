# US-ACCOUNT-02 — Install the Account Kit provider and global blocker

As an application developer integrating Account Kit, I want to register the Account Kit provider and global blocker so that managed account actions are blocked while the actor has an active mode and a mismatched guard or route registration fails during validation.

**Status:** Current when the host registers the provider and applies the blocker to mounted managed routes; the integration targets Account Kit 0.17.6.
**Access:** Application developer with permission to edit `adonisrc.ts` providers and `start/kernel.ts` router middleware.
**Entry:** Register `@kevinjohn/adonisjs-masquerade/account-kit/provider` as a provider and the default export of `@kevinjohn/adonisjs-masquerade/account-kit/managed_blocker_middleware` in `router.use([...])`, after `initialize_auth_middleware`.
**Documentation:** [Install the provider and blocker](../../docs/guide/account-kit.md#install-the-provider-and-blocker).
**Source:** [AccountKitBlocker](../../src/account_kit/managed_blocker_middleware.ts), [AccountKitProvider](../../providers/account_kit_provider.ts).
**Coverage:** [Blocker tests](../../tests/account_kit_blocker.spec.ts), [provider tests](../../tests/account_kit_provider.spec.ts), [lifecycle tests](../../tests/account_kit_lifecycle.spec.ts), [route classification tests](../../tests/account_kit_route_classification.spec.ts).

## Acceptance criteria

- The provider's `ready` hook requires an Account Kit native adapter with a managed guard and Account Kit 0.17.6 authentication service, then calls `kit.authentication.assertGuard(adapter.managedGuard)`. A missing piece throws `InvalidArgumentsException` and startup fails.
- Once the router is committed, the provider checks the registered `accountKit.*` routes against the registration returned by the `account_kit.managed_routes` container service for that router, and rejects verification with `Account Kit managed-route blocker (AccountKitBlocker) is missing` when any mounted `accountKit.*` route lacks the blocker, including the request-time exemptions. In the console, `ready` checks only the guard and leaves routes to `masquerade:routes` (US-OPS-02), so other commands run. Route registration is asserted first: registered `accountKit.*` routes that are not mounted fail verification with an `is not mounted` error. Outside the console, the provider's `boot` hook installs server middleware that verifies before dispatch, whether the router commits before or after `ready`; failure is logged and returns `E_MASQUERADE_UNAVAILABLE` on every request. The verification promise is cached and shared with `ready`. When registration is valid and there are no mounted `accountKit.*` routes, verification succeeds without requiring the blocker or recording it as verified.
- On a request, the global blocker passes any route that is not named `accountKit.*`, and passes `accountKit.account.credential.revoke` and `accountKit.auth.csrf` after validating current route registration and without reading the mode store. These routes let the actor revoke the current credential or obtain a CSRF token while support mode is active.
- For other managed routes it validates the current registration, then applies the raw-actor check: unauthenticated requests continue; an authenticated actor with an unexpired active mode whose account snapshots remain eligible and stamps match receives `E_MASQUERADE_ACTION_BLOCKED` with `blockedBy: 'sensitive'` before the handler; Store and actor-resolution errors produce the public `E_MASQUERADE_UNAVAILABLE` response. The blocker rethrows package request exceptions and translates unexpected actor-resolution errors. An expired stored row is treated as inactive without changing it.
- Once verified, `masquerade:routes` lists managed routes as blocked while active (current credential revocation and CSRF as exempt); otherwise they stay `UNCLASSIFIED`.
- Host-owned account routes are not covered by this global blocker; see US-ACCOUNT-01.

## Managed proof routes

Account Kit 0.17.6 serves its five email-link proof flows on fixed public POST routes that take `{ token }` in the JSON body: `auth.passwordReset.inspect` and `.complete`, `auth.magicLink.inspect` and `.complete`, `auth.emailVerification.inspect` and `.complete`, `auth.invitation.inspect` and `auth.invitation.accept`, and `auth.emailChange.inspect` and `.complete`. Kit names each mounted route `accountKit.<name>`, so the blocker classifies all ten as managed with no list to update.

- For a signed-in actor whose current mode satisfies the blocker’s eligibility and expiry assessment, each mounted proof route is refused with `E_MASQUERADE_ACTION_BLOCKED` before its proof handler, even with a well-formed token body. An inspection is refused the same way; it never reaches Kit's handler or its response.
- While idle, an invalid `{ token }` reaches the Kit handler and returns HTTP 400 with `E_ACCOUNT_KIT_INVALID_PASSWORD_TOKEN` for password reset or `E_ACCOUNT_KIT_INVALID_EMAIL_TOKEN` for email verification and email change.
- The fixture enables password reset, email verification and email-password management, so it mounts six of the ten routes. The magic link and invitation routes need Kit's `magicLinkLogin` and `invitations` capabilities, which the fixture does not enable; the classification test covers their names.
- Current-credential revocation remains available in both strategies; CSRF inspection is present and exempt only with the session strategy.

Generated action links for configured destinations default to `<destination>#token=…`: the host's landing page reads the token from the fragment and posts it. Neither example serves those landing pages.

**Kit source:** [proof routes](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/2de2db24364ef5bbbd4acd5e842b28fece2358d6/src/http/routes.ts#L47-L143), [action link token placement](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/2de2db24364ef5bbbd4acd5e842b28fece2358d6/src/action_urls.ts#L125-L136).
**Proof route coverage:** [managed-route checks](../../examples/account_kit/tests/functional/account_kit_routes.spec.ts), [route classification tests](../../tests/account_kit_route_classification.spec.ts), [demo destination checks](../../examples/account_kit_demo/tests/functional/demo_routes.spec.ts).

## User flow

```mermaid
flowchart TD
    A["Developer registers the Account Kit provider and global blocker"] --> B["Start the application"]
    B --> C{"Do the startup checks pass?"}
    C -->|No| D["Startup fails with a setup error; fix registration"]
    C -->|Yes| E["Actor requests a managed account route; deferred verification runs before dispatch if needed"]
    E -->|Verification fails| V["Request fails unavailable; fix registration"]
    E --> K{"Managed-route registration valid?"}
    K -->|No| R["Request fails unavailable"]
    K -->|Yes| F{"Current credential revocation or CSRF route?"}
    F -->|Yes| G["Route proceeds without a mode check"]
    F -->|No| H{"Actor has an eligible, unexpired active mode?"}
    H -->|Yes| I["Refused: action blocked while masquerading"]
    H -->|No| J["Account Kit handles the incoming credentials or public proof request"]
    H -->|Lookup fails| V
```

## Code flow

Scope: provider startup validation and the global blocker's per-request branch; host handler behaviour is outside this story.

```mermaid
flowchart TD
    A["AccountKitProvider.ready"] --> B{"Adapter, managedGuard and kit.authentication.assertGuard present?"}
    B -->|No| C["Throw startup InvalidArgumentsException"]
    B -->|Yes| D["kit.authentication.assertGuard"]
    D -->|Guard mismatch| C
    D -->|Console| R2["Return; masquerade:routes verifies routes"]
    D --> E{"Router committed?"}
    S["AccountKitProvider.boot outside the console"] --> F["Install server middleware with cached verification promise"]
    E -->|No| D1["Return from ready; server gate runs before dispatch"]
    E -->|Yes| G["Run shared verifyManagedRoutes for the committed router"]
    F --> F1["Before dispatch, VerifyAccountKitRoutesMiddleware.handle runs verification"]
    F1 --> G1["Await the same cached verifyManagedRoutes result"]
    G1 -->|Failure| F2["Log the bounded reason; throw E_MASQUERADE_ACCOUNT_KIT_ROUTES (public unavailable)"]
    G1 -->|Success| L1["next() dispatches the request"]
    D1 -.->|Incoming request| F1
    G --> G2["runVerification resolves account_kit.managed_routes and validates registration for this router"]
    G2 -->|Registration fails| C
    G2 --> Q{"Filter committed routes to accountKit.*; any mounted?"}
    Q -->|No| R["Return without recording blocker verification"]
    Q -->|Yes| H{"checkManagedBlockerCoverage finds blocker on every managed route?"}
    H -->|No| C
    H -->|Yes| I["recordAccountKitBlocker"]
    J["AccountKitBlocker.handle"] --> K{"classifyAccountKitRoute result?"}
    L1 -.->|Router invokes mounted blocker| J
    K -->|Host route| L["next()"]
    K -->|Managed or exempt| T["assertManagedRouteRegistration for this router"]
    T -->|Registration fails| U["Throw E_MASQUERADE_ACCOUNT_KIT_ROUTES"]
    T -->|Exempt| L
    T -->|Managed| N["AccountKitAccountBlocker.handle: raw.check and activeMode"]
    N -->|Credential, identity or mode lookup fails| U2["Throw actor-authentication or existing request exception (public unavailable)"]
    N --> O{"Authenticated with unexpired, eligible, stamp-matching mode?"}
    O -->|Yes| P["Throw E_MASQUERADE_ACTION_BLOCKED"]
    O -->|No| L
```

**Code references:** [provider](../../providers/account_kit_provider.ts), [shared route verification](../../src/account_kit/managed_route_verification.ts), [deferred route verification](../../src/account_kit/verify_routes_middleware.ts), [global blocker](../../src/account_kit/managed_blocker_middleware.ts), [route registration validation](../../src/account_kit/route_validation.ts), [raw actor blocker](../../src/account_kit/account_blocker_middleware.ts), [installation guide](../../docs/guide/account-kit.md#install-the-provider-and-blocker), [route report classification](../../src/integration/route_coverage.ts), [Kit guard assertion](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/2de2db24364ef5bbbd4acd5e842b28fece2358d6/src/authentication.ts#L176-L186), [Kit route registration](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/2de2db24364ef5bbbd4acd5e842b28fece2358d6/src/http/route_registration.ts#L26-L60).
