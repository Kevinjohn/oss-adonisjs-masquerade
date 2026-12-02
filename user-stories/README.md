# User story catalogue

Source-reviewed integration and operator journeys for Masquerade's HTTP controls, effective identity, Account Kit blocker, route report and retention command.

“Current” records source availability under the stated configuration; it does not claim that an application journey was run.

Source baseline: `fde68f0c931198bcc4dbff679eefa68a44b52fe5` (0.9.0).

This refresh reconciles package implementation, exported runtime APIs, the new scoped service fake, configure templates and Ace commands. Tests, examples and previously catalogued test-support journeys remain outside scope. The baseline contained 25 stories: 21 reconciled package stories and four retained outside scope (US-TESTING-01/02, US-AUDIT-03 and US-CONTEXT-03). The four retained stories keep their historical availability labels.

Targeted audit reconciliation at `bc612708` covers the scaffold’s context enforcement in US-SETUP-01 and route verification in US-OPS-02. Both stories retain their operator status.

The targeted update at `3faa87d` reconciles ordinary edit admission and account invalidation in US-ACTOR-03 and US-ACCOUNT-03, and adds US-EDIT-01 for the transaction-time edit guard released in v0.11.0. The catalogue now contains 26 stories.

A targeted source correction at `dc408a5b3e108b7e5ad6626af293e6cd2542ce62` updates the status, effective guard, context, housekeeping and test-helper stories. It does not supersede the earlier full-scope baseline. [GAP-02](GAPS.md#guide-discrepancy-at-dc408a5) records a guide mismatch.

## Index

| Story                                                                                                                                        | Action                                                | Access                                                 | Status   |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ | -------- |
| [US-SETUP-01 — Configure policy, authority and request wiring](configure-masquerade/us-setup-01-configure-masquerade.md)                     | Configure policy, authority and request wiring        | Application developer                                  | Operator |
| [US-ACTOR-01 — Start a support mode for an eligible target](start-stop-mode/us-actor-01-start-stop-mode.md)                                  | Start a support mode                                  | Signed-in actor                                        | Current  |
| [US-ACTOR-02 — Read customer routes as the effective account](view-effective-account/us-actor-02-view-effective-account.md)                  | Read customer routes as the effective account         | Authorised support actor                               | Current  |
| [US-ACTOR-03 — Make an allowed mutation during support](edit-effective-account/us-actor-03-edit-effective-account.md)                        | Make an allowed mutation during support               | Support actor with editable mode and target permission | Current  |
| [US-EDIT-01 — Guard a support edit in its database transaction](edit-effective-account/us-edit-01-guard-edit-in-transaction.md)              | Guard a support edit in its database transaction      | Application developer with compatible integrations     | Current  |
| [US-ACTOR-04 — Stop the current support mode](start-stop-mode/us-actor-04-stop-mode.md)                                                      | Stop the current support mode                         | Signed-in actor                                        | Current  |
| [US-ACTOR-05 — Change the access level of a support mode](start-stop-mode/us-actor-05-change-mode-access.md)                                 | Stop and restart with a selected access level         | Signed-in actor                                        | Current  |
| [US-ACTOR-06 — Read support mode status and context](start-stop-mode/us-actor-06-read-mode-status.md)                                        | Read support mode status and context                  | Signed-in actor; token ability for bearer access       | Current  |
| [US-CONTEXT-01 — Submit a request with the current mode context](submit-context-token/us-context-01-submit-context-token.md)                 | Submit a request with current mode context            | Authenticated actor on covered route                   | Current  |
| [US-ACCOUNT-01 — Keep native account operations on the actor account](protect-native-account/us-account-01-protect-native-account.md)        | Protect native account operations                     | Application developer                                  | Current  |
| [US-ACCOUNT-02 — Install the Account Kit provider and global blocker](protect-native-account/us-account-02-install-account-kit-blocker.md)   | Install provider and global blocker                   | Application developer                                  | Current  |
| [US-CONTEXT-02 — Show mode status and the context field in Edge views](submit-context-token/us-context-02-share-edge-context.md)             | Show status and context field in Edge views           | Application developer                                  | Current  |
| [US-TESTING-01 — Exercise support mode in API client tests](testing/us-testing-01-api-client-masquerading.md)                                | Exercise support mode in API client tests             | Application test author                                | Current  |
| [US-TESTING-02 — Verify a custom control store against the package contract](testing/us-testing-02-verify-control-store.md)                  | Verify a custom control store                         | Application test author                                | Current  |
| [US-AUDIT-01 — Attach actor and target identity to a host audit record](audit-business-work/us-audit-01-attach-audit-fields.md)              | Attach identity fields to a host audit record         | Application developer                                  | Current  |
| [US-OPS-01 — Inspect active support modes](inspect-active-modes/us-ops-01-inspect-active-modes.md)                                           | Inspect active support modes                          | Host operator                                          | Operator |
| [US-OPS-02 — Review route coverage for Masquerade](review-routes/us-ops-02-review-routes.md)                                                 | Report and verify route coverage                      | Application maintainer                                 | Operator |
| [US-OPS-03 — Expire lapsed modes and prune retained events](expire-retain-modes/us-ops-03-expire-retain-modes.md)                            | Expire modes and prune events                         | Host operator                                          | Operator |
| [US-OPS-04 — Revoke one or all active support modes](expire-retain-modes/us-ops-04-revoke-active-modes.md)                                   | Revoke one or all active modes                        | Host operator                                          | Operator |
| [US-SETUP-02 — Select the credential transport for each route](configure-masquerade/us-setup-02-select-credential-transport.md)              | Select the credential transport for each route        | Application developer                                  | Current  |
| [US-ACCOUNT-03 — End support when an account or its permissions change](protect-native-account/us-account-03-invalidate-account-snapshot.md) | End support when an account or its permissions change | Host policy owner                                      | Current  |
| [US-AUDIT-02 — Observe committed transitions](audit-business-work/us-audit-02-observe-transitions.md)                                        | Observe committed transitions                         | Application developer                                  | Current  |
| [US-AUDIT-03 — Review a page of transition history](audit-business-work/us-audit-03-review-transition-history.md)                            | Review a page of transition history                   | Reviewer authorised by the host                        | Current  |
| [US-CONTEXT-03 — Recover a stale or restored browser workspace](submit-context-token/us-context-03-recover-browser-intent.md)                | Recover a stale or restored browser workspace         | Signed-in example operator                             | Current  |
| [US-SETUP-03](configure-masquerade/us-setup-03-register-integration-callbacks.md)                                                            | Register integration callbacks during provider boot   | Application developer                                  | Operator |
| [US-TESTING-03](testing/us-testing-03-fake-masquerade.md)                                                                                    | Override Masquerade service methods in a test         | Application test author                                | Current  |

## Catalogue records

- [Portable story template](TEMPLATE.md)
- [Roles and source map](REFERENCE.md)
- [Capability coverage](COVERAGE.md)
- [Decision gaps](GAPS.md)
