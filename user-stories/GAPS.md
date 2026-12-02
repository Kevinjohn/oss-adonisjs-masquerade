# Decision gaps

The accepted actor/target, read-only default, edit access, route coverage and context contracts are recorded in [the Masquerade technical specification](../docs/maintainers/design/spec-masquerade.md) and summarised in [security](../docs/guide/security.md), [usage](../docs/guide/usage.md) and [route report](../docs/guide/route-report.md).

The host supplies the history route, ability and view in [US-AUDIT-03](audit-business-work/us-audit-03-review-transition-history.md). The package provides no mounted review screen. The React, Vue and JSON workspaces in [US-CONTEXT-03](submit-context-token/us-context-03-recover-browser-intent.md) demonstrate recovery for their own clients. A consuming application needs to verify its middleware order, policies and browser flows separately.

**GAP-01 — Duplicate native adapter registration: fixed in the guide.** The
[callback registration guide](../docs/guide/setup.md#registering-callbacks-from-a-provider) and
[US-SETUP-03](configure-masquerade/us-setup-03-register-integration-callbacks.md) now match
[runtime validation](../src/integration/runtime_builder.ts#L44). A container binding and a
registration can supply the same native adapter instance. Distinct instances fail at startup.

The previous catalogue recorded review findings for issue 337 against `origin/main` at `c93b1c2`. The package portions were rechecked at `0eaf3b95`; the example and test portions are outside this refresh. Corrections recorded in the catalogue: the effective access-token facade omits `currentAccessToken` only in its TypeScript type; `masquerade:routes` now identifies direct named registrations of `AccountKitAccountBlocker` on host-owned routes; wrappers still need manual review, so blocker placement there is a manual review. These are documentation corrections, not package/contract mismatches.

## Package refresh dispositions at 0eaf3b95

- **CAT-01 — Baseline and scope: fixed.** README, REFERENCE and COVERAGE now identify the 0.7.1 package baseline and the four excluded retained stories. The package does not mount the history screen or own restored browser workspace behavior; those example journeys remain outside the claim.
- **CAT-02 — Configure migrations: fixed.** [configure](../configure.ts#L381) discovers modes and events migrations independently and generates missing migrations only. US-SETUP-01 now preserves each existing table migration on force, documents limiter prerequisites and optional flags, and uses the actual plural resolver symbol.
- **CAT-03 — Actual middleware/controller symbols: fixed.** [context middleware](../src/http/context_middleware.ts#L29) owns `handle`; no exported `masqueradeContext` function exists. Controller diagrams and the copied template name private `#control`, not a public method.
- **CAT-04 — Missing public capabilities and defaults: fixed.** Coverage maps all package export paths; shared configuration/Lucid inputs, named markers and `resolveView` invalidation recovery are documented in their owning stories/reference. Persistence is traced through its actual shared transaction boundary rather than attributed to testing helpers.
- **CAT-05 — Outcome branches: fixed.** Status limits/errors, observer failure isolation, Edge failures and invalidation commit failures are explicit in their flows. Other package flows were reviewed as complete actions through their named source boundaries, including unchanged branches.

No additional package/decision mismatch was identified within this source-only scope. No test, example client, external consuming application or independent security audit is implied.

## Package refresh at 044207c

- **CAT-06 — Account Kit 0.11.0 managed-route validation: fixed.** [Provider startup](../providers/account_kit_provider.ts) asserts the guard through the authentication service and checks committed routes via the managed-route container service. The [request blocker](../src/account_kit/managed_blocker_middleware.ts) uses the same registration source for managed requests. US-ACCOUNT-02 records both paths and US-OPS-02 names current credential revocation and CSRF as the [shared exemptions](../src/integration/account_kit_route_classification.ts).

## Package refresh at fde68f0

- **CAT-07 — Static migration discovery and deferred store construction: fixed.** US-SETUP-01 documents inspection of host database configuration without executing it. US-SETUP-03 identifies the first container runtime resolution as the store construction boundary.
- **CAT-08 — Managed blocker and scoped fake: fixed.** US-ACCOUNT-02 documents the per-router registration cache and Account Kit 0.12.0. US-TESTING-03 documents the public scoped service override.

## Guide discrepancy at dc408a5

- **GAP-02 — Expired raw status presentation: unresolved.** The [usage guide](../docs/guide/usage.md#read-status-and-start) says an expired stored row can still appear active until admission or cleanup. [CoreService.status](../src/service.ts) instead returns an idle view with the persisted row's context token when the deadline has passed, without clearing the row. [US-ACTOR-06](start-stop-mode/us-actor-06-read-mode-status.md) records the current behavior. The [accepted specification](../docs/maintainers/design/spec-masquerade.md) and [security guide](../docs/guide/security.md#duration-transition-and-recovery-behaviour) agree with the implementation. The usage guide needs correction; this catalogue change does not alter it.

## Package refresh at 10812fb

- **CAT-09 — Operator scan boundaries: reconciled.** [US-OPS-01](inspect-active-modes/us-ops-01-inspect-active-modes.md) records the current-time filter and the difference between the returned limit and SQL page size. [US-OPS-04](expire-retain-modes/us-ops-04-revoke-active-modes.md) distinguishes a single owner lookup from the bulk scan, which includes lapsed rows and can finish while malformed or exhausted rows remain. [Lucid store](../src/stores/lucid.ts), [operator warnings](../src/skipped_mode_reporter.ts).
- **CAT-10 — Account Kit integration: reconciled.** [US-SETUP-02](configure-masquerade/us-setup-02-select-credential-transport.md) and [US-ACCOUNT-02](protect-native-account/us-account-02-install-account-kit-blocker.md) link the v0.16.0 guard and managed-route registration contracts. The host still needs to verify the configured guard and middleware placement.

## Retained host recipe

[US-AUDIT-03](audit-business-work/us-audit-03-review-transition-history.md) is Hidden: the package provides a ledger but no history-query API or review screen. The example retains a [controller](../examples/native-session/app/controllers/masquerade_history_controller.ts) and query helpers, but has no mounted history route or corresponding view. The [guide](../docs/guide/audit.md) asks the host to provide these pieces; the retained story describes that intended integration without promising an existing entry.
