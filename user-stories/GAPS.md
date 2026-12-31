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
- **CAT-02 — Configure migrations: fixed.** [configure](../configure.ts#L368) discovers modes and events migrations independently and generates missing migrations only. US-SETUP-01 now preserves each existing table migration on force, documents limiter prerequisites and optional flags, and uses the actual plural resolver symbol.
- **CAT-03 — Actual middleware/controller symbols: fixed.** [context middleware](../src/http/context_middleware.ts#L45) owns `handle`; no exported `masqueradeContext` function exists. Controller diagrams and the copied template name private `#control`, not a public method.
- **CAT-04 — Missing public capabilities and defaults: fixed.** Coverage maps all package export paths; shared configuration/Lucid inputs, named markers and `resolveView` invalidation recovery are documented in their owning stories/reference. Persistence is traced through its actual shared transaction boundary rather than attributed to testing helpers.
- **CAT-05 — Outcome branches: fixed.** Status limits/errors, observer failure isolation, Edge failures and invalidation commit failures are explicit in their flows. Other package flows were reviewed as complete actions through their named source boundaries, including unchanged branches.

No additional package/decision mismatch was identified within this source-only scope. No test, example client, external consuming application or independent security audit is implied.

## Package refresh at 044207c

- **CAT-06 — Account Kit 0.11.0 managed-route validation: fixed.** [Provider startup](../providers/account_kit_provider.ts) asserts the guard through the authentication service and checks committed routes via the managed-route container service. The [request blocker](../src/account_kit/managed_blocker_middleware.ts) uses the same registration source for managed requests. US-ACCOUNT-02 records both paths and US-OPS-02 names current credential revocation and CSRF as the [shared exemptions](../src/integration/account_kit_route_classification.ts).

## Package refresh at fde68f0

- **CAT-07 — Static migration discovery and deferred store construction: fixed.** US-SETUP-01 documents inspection of host database configuration without executing it. US-SETUP-03 identifies the first container runtime resolution as the store construction boundary.
- **CAT-08 — Managed blocker and scoped fake: fixed.** US-ACCOUNT-02 documents the per-router registration cache and Account Kit 0.12.0. US-TESTING-03 documents the public scoped service override.

## Guide discrepancy at dc408a5

- **GAP-02 — Expired raw status presentation: fixed in the guide.** The [usage guide](../docs/guide/usage.md#read-status-and-start) now matches [CoreService.status](../src/service.ts), which returns an idle view with the persisted row's context token when the deadline has passed, without clearing the row. [US-ACTOR-06](start-stop-mode/us-actor-06-read-mode-status.md), the [accepted specification](../docs/maintainers/design/spec-masquerade.md), and the [security guide](../docs/guide/security.md#duration-transition-and-recovery-behaviour) all agree with the implementation.

## Package refresh at 10812fb

- **CAT-09 — Operator scan boundaries: reconciled.** [US-OPS-01](inspect-active-modes/us-ops-01-inspect-active-modes.md) records the current-time filter and the difference between the returned limit and SQL page size. [US-OPS-04](expire-retain-modes/us-ops-04-revoke-active-modes.md) distinguishes a single owner lookup from the bulk scan, which includes lapsed rows and can finish while malformed or exhausted rows remain. [Lucid store](../src/stores/lucid.ts), [operator warnings](../src/skipped_mode_reporter.ts).
- **CAT-10 — Account Kit integration: reconciled.** [US-SETUP-02](configure-masquerade/us-setup-02-select-credential-transport.md) and [US-ACCOUNT-02](protect-native-account/us-account-02-install-account-kit-blocker.md) link the v0.17.0 guard and managed-route registration contracts. The host still needs to verify the configured guard and middleware placement.

## Retained host recipe

[US-AUDIT-03](audit-business-work/us-audit-03-review-transition-history.md) is Hidden: the package provides a ledger but no history-query API or review screen. The example retains a [controller](../examples/native-session/app/controllers/masquerade_history_controller.ts) and query helpers, but has no mounted history route or corresponding view. The [guide](../docs/guide/audit.md) asks the host to provide these pieces; the retained story describes that intended integration without promising an existing entry.

## Catalogue refresh at d33503d

The previous source-reviewed revision was `10812fbf9dbc3637d74babb661729ae217f1977e`. This refresh reconciles the shipped package and its documented host and example boundaries with `d33503d93f256e58995a9b3160178417e108ef80`. It includes the subsequent configure, guard wiring, store lifecycle, route verification and operator changes, along with the release's Account Kit 0.17.3 pin.

- **CAT-11 — Installation and upgrades: fixed.** Configure keeps existing scaffolds on an ordinary rerun and can reject a conflicting route profile or literal raw guard. The pre-0.12 Lucid upgrade is a separate transactional journey with a current-schema no-op and SQLite rebuild refusals. [Configure story](configure-masquerade/us-setup-01-configure-masquerade.md), [upgrade story](configure-masquerade/us-setup-04-upgrade-lucid-tables.md), [configure source](../configure.ts), [upgrade source](../src/stores/lucid_upgrade.ts).
- **CAT-12 — Operator boundaries: fixed.** The route report runs Account Kit verification after router commit even in report-only mode. Status, stop and prune use the opened runtime store where available, and the diagrams distinguish confirmed progress, skipped work and uncertain writes. The host's owner-erasure recipe has its own story. [Route report](review-routes/us-ops-02-review-routes.md), [status](inspect-active-modes/us-ops-01-inspect-active-modes.md), [stop](expire-retain-modes/us-ops-04-revoke-active-modes.md), [prune](expire-retain-modes/us-ops-03-expire-retain-modes.md), [owner erasure](expire-retain-modes/us-ops-05-erase-retired-owner.md).
- **CAT-13 — Request and test boundaries: fixed.** The effective facade compares live raw state to the actual admitted actor. The Edge banner requires a named POST stop route for its form, the conformance suite's optional hooks have explicit coverage conditions, and test fakes record the derived transaction check. [Effective guard](view-effective-account/us-actor-02-view-effective-account.md), [Edge story](submit-context-token/us-context-02-share-edge-context.md), [conformance](testing/us-testing-02-verify-control-store.md), [test fake](testing/us-testing-03-fake-masquerade.md).
- **CAT-14 — Example workspace inventory: fixed.** Browsing the raw example workspace and its offered customer choices is distinct from starting a mode or recovering stale browser intent. The stories describe each example's entry and response independently of the package service. [Workspace browsing](browse-support-workspace/us-actor-07-browse-demo-workspace.md), [browser recovery](submit-context-token/us-context-03-recover-browser-intent.md).

The history screen remains intentionally host-owned. Its absent route and view remain recorded as Hidden.

| Gap                                                   | Accepted text                                                                                                                                                                                                               | Current behaviour                                                                                                                                                                                                                                                                                                                                        | Catalogue treatment and resolution                                                                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| GAP-03 — Account Kit route verification lifecycle     | [Technical specification §15.4](../docs/maintainers/design/spec-masquerade.md#154-managed-route-blocker) describes the provider committing routes in console `ready()` and treats first-request verification as a fallback. | [The provider](../providers/account_kit_provider.ts) checks the guard in console `ready()`; [the route report](../commands/routes.ts) commits and verifies. Outside the console the provider installs the [server gate](../src/account_kit/verify_routes_middleware.ts) in `boot()`; it shares verification with `ready()` when the router is committed. | US-ACCOUNT-02 and US-OPS-02 describe the shipped lifecycle. Reconcile the accepted lifecycle text with the current command and request owners.       |
| GAP-04 — Start response and observer invocation order | [Technical specification §7.1](../docs/maintainers/design/spec-masquerade.md#71-start) orders return of the committed view before emission.                                                                                 | [`commitTransition`](../src/mode_transition.ts#L70) invokes the emitter and logger without awaiting them after acknowledged persistence. [`start`](../src/service.ts#L499) builds the view after that call returns.                                                                                                                                      | US-ACTOR-01 and US-AUDIT-02 describe the persisted and observable ordering. Align the start algorithm text with the shared observation rule in §6.2. |

## Catalogue refresh at c9ee064

The previous source-reviewed revision was `a61febd7eb393aaf598ee604238ae1f75e3c3dfa`. The [current catalogue](README.md) retains all 29 stories.

- **Managed-route verification: reconciled.** [US-ACCOUNT-02](protect-native-account/us-account-02-install-account-kit-blocker.md) distinguishes registration validation, the empty managed-route set and blocker verification. The [integration guide](../docs/guide/account-kit.md#install-the-provider-and-blocker) now distinguishes startup failure from request-time failure. [Verification source](../src/account_kit/managed_route_verification.ts), [startup coverage](../tests/account_kit_provider.spec.ts).
- **Request failure and command evidence: reconciled.** The blocker stories distinguish the request exception from its public code. Status, stop and prune use the shared [CLI error formatter](../src/format_error_cause.ts) for unavailable errors with a cause. The command keeps its own progress-error path where applicable.
- **Public and example boundaries: retained.** The HTTP subpath still exports the marker factories after removal of the internal barrel. The native-session example passes its existing key as a string to the [encryption driver](../examples/native-session/config/encryption.ts). The Vue changes preserve the same controls and expiry text. The existing lifecycle and observer-order gaps remain open.

## Catalogue refresh at 27175a3

The previous catalogue baseline was `c9ee064a135599b07d4541a353c8847bbfd994f1`; this refresh reconciles the package at `27175a32b08db726ecd222f3295bc790d3ef336e`.

- **CAT-15 — Bar customisation entry and coverage: fixed.** The shipped `masquerade:eject-bar` command now has [US-SETUP-05](configure-masquerade/us-setup-05-customise-masquerade-bar.md), with overwrite and in-application path behavior, configuration handoff, source validation and request-time fallback. The [coverage matrix](COVERAGE.md), [index](README.md), and [shared source map](REFERENCE.md) map the command and bar runtime; the story links the [bar guide](../docs/guide/masquerade-bar.md), [eject command tests](../tests/eject_bar_command.spec.ts), and [HTTP bar tests](../tests/http_bar.spec.ts).
