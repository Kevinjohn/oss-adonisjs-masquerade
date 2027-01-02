# Changelog

## Unreleased

## 0.15.4 - 2027-01-02

- Use Account Kit `0.19.1` exactly when the optional integration is installed.
  Update the demo to use Account Admission `0.13.1`.
- Build and test with patched `minimatch` and `glob` releases. Applications never install them
  through this package, and its published code is unchanged.

## 0.15.3 - 2027-01-01

- Use Account Kit `0.19.0` exactly when the optional integration is installed.
  Update the demo to use Account Admission `0.13.0`.

## 0.15.2 - 2026-12-31

- Use Account Kit `0.18.3` exactly when the optional integration is installed.
  Update the demo to use Account Admission `0.12.2`.
- Document how to export, customise, and render the masquerade bar.
- Keep bar exports inside the application and refuse to replace linked bar files.

## 0.15.1 - 2026-12-29

- Use Account Kit `0.18.2` exactly when the optional integration is installed. Update the
  demo to use Account Admission `0.12.1`.
- Move guard selection test support out of the package and remove unused example code.

## 0.15.0 - 2026-12-28

### Added

- Add `MasqueradeRuntime.prune(options?)`, which runs the same housekeeping pass as
  `masquerade:prune` from application code, and export the `PruneOptions` and `PruneResult` types.
  An application with its own `MasqueradeRuntime` subclass must implement `prune`.

## 0.14.0 - 2026-12-27

### Added

- Inject a default single-line masquerade bar with a red glow at the bottom of authenticated HTML
  responses when masquerade is active, with `bar: false` to disable, `bar.source` for custom HTML files or
  HTML/CSS/JS folders, `bar.render` for programmatic rendering, and `node ace masquerade:eject-bar`
  to scaffold custom bar assets.

### Changed

- Show the default bar without configuration. Applications that already render their own banner should set
  `bar: false`.
- Use Account Kit `0.18.1` exactly for the optional integration and Account Admission `0.12.0` in the demo.
- Move the guides and generated API reference to Astro Starlight. The documentation build checks
  local links, assets and heading anchors in the downloadable site.

## 0.13.7 - 2026-12-26

- Use Account Kit `0.18.0` exactly for the optional integration and Account Admission `0.11.0` in the demo.
- Extend the tests for write refusal in view mode across lifecycle transitions.

## 0.13.6 - 2026-12-24

- Require Node.js 24.11.1 or later.
- Use Account Kit `0.17.6` exactly for the optional integration and Account Admission `0.10.6` in the demo.
- State the exact Node.js floor in the setup, example and contributor guides.
- Stop shipping `SECURITY.md` in the archive. The security policy is now at `.github/SECURITY.md` in the repository.

## 0.13.5 - 2026-12-17

- Use Account Kit `0.17.5` exactly for the optional integration and Account Admission `0.10.5` in the demo.
- Defer CLI logger access until an unavailable error needs reporting and refresh development tooling.

## 0.13.4 - 2026-12-11

- Require Account Kit `0.17.4` exactly for the optional integration. Move the compatibility hosts
  and demo to Account Kit `0.17.4` and Account Admission `0.10.4`, which declares Account Kit
  `0.17.4` as its exact peer.

## 0.13.3 - 2026-12-09

- Require Account Kit `0.17.3` exactly for the optional integration. Update the Account Kit
  compatibility hosts and demo to the published Account Kit `0.17.3` and Account Admission `0.10.3`
  releases.

## 0.13.2 - 2026-12-07

- Require Account Kit `0.17.2` exactly for the optional integration. Update the Account Kit
  compatibility hosts and demo to the published Account Kit `0.17.2` and Account Admission `0.10.2`
  releases.
- Align the build command and development tool ranges with the suite.

## 0.13.1 - 2026-12-07

- Development only: test scripts set their environment variables with a plain shell prefix, and the
  `cross-env` dev dependency is removed. The build copies the stub templates with the `tsdown`
  `copy` option, and the `copyfiles` dev dependency is removed. The published package is
  unchanged.

## 0.13.0 - 2026-12-06

- Require Account Kit `0.17.0` exactly. Upgrade the packages together. Its managed email-link
  proof routes (inspect, complete and invitation accept, which take `{ token }` in the JSON body)
  are named `accountKit.*`, so the global blocker refuses them during an active mode with no
  configuration change.
- Align the compatibility hosts and demo with Account Admission `0.10.0` and its matching Kit peer.
  The fixture now checks the proof routes on every run, not only against a pre-release Kit build.

- Clarify the route report for effective guards over different raw guards.
- Prune and stop name malformed rows separately and print the failure cause. A prune pass that
  skips rows now reports `E_MASQUERADE_PRUNE_PROGRESS` with phase `malformed_candidate`,
  `malformed_row` or `unadvanceable_row` (previously `candidate`, `read` or `expiry_commit`), and
  a later store failure in the same pass carries the skipped phase in `skippedPhase`.
- `masquerade:stop --actor` says when no mode matched.
- Add `masquerade:stop --namespace`; state the whole-store scope of `--all` and status.

- Add the `UpgradeMasqueradeTablesV1` migration to upgrade tables created before 0.12 without
  losing rows. It moves each idle row's ended mode ID into `ended_mode_fingerprint`, drops the mode
  ID earlier versions recorded on `control_noop` events, and adds the lifecycle checks; SQLite
  rebuilds both tables. Without it, a 0.12 store answers 503 on those databases.
- Export `E_MASQUERADE_INVALID_MODE_ROW` from the `errors` namespace.
- Setup exception messages name the configuration field.
- Progress exceptions carry their own message; a failed bulk stop reports expired clears.
- Export one `E_MASQUERADE_*` class per unavailable cause. Codes and responses are unchanged.
  An invalid limit or instant passed to a bundled store's batch method throws core
  `InvalidArgumentsException`.
- Export `MasqueradeFake` and `MasqueradeOverrides` from `./types`.
- Export `AuditOutcomeCode`.
- Type `MasqueradeAuditFields` as a union of the two valid shapes. Code that builds an impossible
  combination stops compiling; the serialised object is unchanged.
- Narrow `MasqueradeSetupErrorField` to the fields setup exceptions carry. This is a type-level
  break: code that compares `.field` with a removed member stops compiling. `.field` never carried
  those values; their checks throw `InvalidArgumentsException`.
- Export the Lucid table names and use them in generated migrations.
- Bind `masquerade.runtime` as a container singleton that retries a failed build.
- Reopen the control store after it fails or retires, without retrying the failed write.
- Operator commands reuse the runtime's control store.
- Gate requests when Account Kit route verification fails at web startup. The provider installs
  the verification middleware at `boot`, so a web process whose router committed before `ready`
  answers 503 instead of serving managed routes without the blocker.
- Log the reason when deferred Account Kit route verification fails: `registration`,
  `blocker_missing` or `unexpected`. The response stays generic.
- `masquerade:routes` verifies Account Kit coverage itself, in every environment; a coverage
  failure no longer blocks other commands such as `masquerade:stop`.
- Name the Account Kit blocker class in route messages: the managed-route blocker
  (`AccountKitBlocker`) and the account blocker (`AccountKitAccountBlocker`).
- `sensitive()` and `allowMutation()` now return a reference to `MasqueradeRouteMarkerMiddleware`,
  the same shape `middleware.masquerade({ marker })` builds. `.use()` usage is unchanged.
- Report the original setup error when the control store cannot open. Other open failures keep
  their error as `cause`; status and stop no longer flatten a missing store method.
- Report failed observer delivery to the configured logger with diagnostic operation `deliver`.
- Report unexpected actor authentication failures as diagnostics (operation `authenticate_actor`). An adapter's
  client errors (status below 500) still pass through unchanged.
  An unknown adapter error becomes `E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED` with the error as
  its `cause`; native 401s and request refusals pass through unlogged.
- Log why a route's guards cannot be selected (`component: 'guard_wiring'` with its `reason`), once
  per request.
- Name clock skew when a transition would move a mode back in time: stop, start and admission
  throw `E_MASQUERADE_CLOCK_INVALID` and log a `store`/`clock` diagnostic. A bulk stop
  (`masquerade:stop --all`) leaves such a row for a later pass as a stall.
- Configure refuses to add a second control-route profile, including over controls mounted by hand
  in `start/routes.ts`.
- `--banner` also generates the form controller.
- The generated banner renders when no stop route is named `masquerade.stop`.
- Configure adds optional scaffolds to an existing install without `--force`. It refuses new route
  files whose `--guard` differs from the guard in the kept `config/masquerade.ts`.
- Configure warns when it cannot read a custom migrations path.
- Configure ignores flags from an outer command.
- Validate owner bounds on every write and keep persisted rows readable when start input rules
  tighten.
- The memory store's `activeBatch` skips revision-exhausted and malformed rows and reports their
  owners through `onSkipped`, as the Lucid store does. `MemoryControlStore.seed` stores a row
  without validation.
- The conformance suite checks `activeAt` and that `readForUpdate` rejects a non-transaction for
  every store, and adds `readForUpdate` and skipped-row cases for stores that pass the new
  `transaction` and `seed` options.
- One prune pass drains audit retention in up to 100 batches, and `masquerade:prune` warns when
  expired events remain.
- Refuse an effective guard that wraps a raw guard other than the one it authenticates through.
- A target ID the database cannot represent is refused as unknown, not unavailable.
- Native and Account Kit authorities share owner derivation and raw actor authentication. An
  over-long account ID now fails before the incarnation callback runs, and Auth's
  `E_UNAUTHORIZED_ACCESS` from a token or Account Kit guard lookup passes through as 401.
- The effective guard stops reporting its user after a raw login or logout in the same request.
- `admit` fakes authenticate the raw guard and drive transaction checks; `resolve` and `resolveView`
  fakes need `admit`, and `fakeMasquerade` throws without it.
- `logger` accepts a factory; generated configs log through the application logger.
- Edge status follows the service's expiry clock.

## 0.12.2 - 2026-12-02

- Filter lapsed rows before the `masquerade:status` listing limit in both the Lucid and memory
  stores. Older expired modes no longer hide newer live modes or their limit notice.
- Continue Lucid active scans past malformed and revision-exhausted rows. Status and bulk stop
  report skipped owner keys once per command, preserving the bytes of SQLite binary keys as
  hexadecimal so they remain distinct from text keys.
- Keep `masquerade:stop --all` able to clear lapsed active rows and count expired clears
  separately. Earlier skipped-row warnings remain visible if a later batch fails.
- Add optional `activeAt` and `onSkipped` inputs to `activeBatch`, retaining its array result.
  Custom stores can apply the cutoff before their limit and report skipped owners.

## 0.12.1 - 2026-12-02

- Require Account Kit `0.16.0` exactly. Upgrade the packages together.
- Align the compatibility hosts and demo with Account Admission `0.8.0` and its matching Kit peer.

## 0.12.0 - 2026-12-02

- Require Account Kit `0.15.0` exactly when using its integration. The demo and compatibility
  hosts install Account Admission `0.7.0` with the matching Kit peer.

- Apply test fakes to runtime admission, actor and active-mode checks in test environments.
  The API client helper refuses a pre-existing mode and reports lost credentials during cleanup.
- Bound operator stop-all scans, report expired clears separately and warn when a single stop's
  commit is uncertain. Prune continues past malformed expiry rows.
- Retire the Lucid adapter on release failures without shutting down the host pool or changing
  confirmed commit results. Memory-store batches validate input and prune audit events in the
  same order as Lucid.

- Preserve request admission failures in transactional edit checks and report invalid Lucid
  transaction arguments separately from unavailable storage.
- Coalesce concurrent effective guard authentication and require context middleware on unsafe
  effective routes even while idle. Empty named Auth guard options select the configured default
  for Masquerade route classification.
- Verify Account Kit blocker coverage after deferred router commit. Managed routes also check
  the current registration before serving exempt actions.

- Close the mode transition matrix and validate lifecycle columns in fresh SQLite and PostgreSQL
  schemas. Idle rows no longer retain the previous mode ID.
- Hide expired modes from raw status and the operator listing while retaining the context token
  for recovery. Account Kit blockers verify account eligibility and security stamps before
  reporting an unexpired mode as active.

- Validate control routes when they are mounted and use the same guard selection in
  `masquerade:routes` and request handling. Retry transient callback factory failures.
- Validate absent and persisted context-token formats separately. Generated HTML controls
  negotiate an explicit HTML media type, and the generated banner shares admitted status with
  private, no-store caching.
- Preserve literal configure flags and environment connection names. Refuse migration paths
  that contain non-static entries.

## 0.11.0 - 2026-12-01

- **Breaking:** The optional integration requires Account Kit `0.14.0` exactly. Use Account
  Admission `0.5.0` when admission is enabled.
- Add `service.assertActiveInTransaction(ctx, trx)` to recheck admitted edit modes and lock the
  mode through a host write transaction on Lucid SQLite or PostgreSQL.
- Update combined starter app and recipe links to Starter Examples v0.19.0.

## 0.10.0 - 2026-11-30

- **Breaking:** Require Account Kit `0.13.0` exactly for the optional integration. Use Account
  Admission `0.3.0` when admission is enabled.
- Generate `config/masquerade.ts` with context token enforcement enabled. Existing applications
  can explicitly select `report` while migrating their forms and clients.
- Flag marked business routes without compatible effective auth. Add `masquerade:routes --verify`
  to check all routes outside effective auth, with exact exclusions for reviewed raw or public
  host routes. Recognise string controller registrations and require one raw guard with a native
  adapter for package controls.

## 0.9.0 - 2026-11-30

- **Breaking:** Require Account Kit `0.12.0` exactly for the optional integration (with Account
  Admission `0.2.0` when admission is enabled).
- Defer control store initialisation past `MasqueradeProvider.boot()` until the runtime is first
  resolved (or `ready()`), while keeping configuration and native guard validation in `boot()`.
  Consumers can now import `db` from `@adonisjs/lucid/services/db` inside `config/masquerade.ts`.
- Add `fakeMasquerade(app, overrides)` (and `MasqueradeFake` / `MasqueradeOverrides` types) to
  `@kevinjohn/adonisjs-masquerade/testing` for scoped, disposable `MasqueradeService` method
  overrides that reach `services/main`, container resolutions, controllers and middleware.
- Inspect `config/database.ts` statically via TypeScript AST during `node ace configure` instead of
  dynamically importing it, so pre-boot configuration works when `config/database.ts` imports
  `#start/env`.
- Memoize `assertManagedRouteRegistration` per `(router, registration)` in `AccountKitBlocker` so
  steady-state requests to managed `accountKit.*` routes do not call `router.toJSON()` on every
  request.
- Apply conventions review polish: extract `#hashStamp` and early-return invalidations in
  `MasqueradeService.#admit`, update security-stamp and form-controller stub wording, fix TSDoc
  `@example` blocks, record the `VOC-3` departure in `DECISIONS.md`, and remove the untagged
  `0.1.2-alpha` changelog heading.

## 0.8.0 - 2026-11-29

- **Breaking:** Require Account Kit `0.11.0` exactly for the optional integration. Use
  `managedRoutes.register(router, options)` from the Account Kit managed routes service. Hosts using
  admission install Account Admission `0.1.0` separately and update their configuration, provider
  and middleware as described in the [integration guide](https://kevinjohn.github.io/oss-adonisjs-masquerade/guide/account-kit).

- Add `MasqueradeRouteMarkerMiddleware` (`/route_marker_middleware`, also exported from `/http`),
  the named-middleware form of `sensitive()` and `allowMutation()`:
  `.use(middleware.masquerade({ marker: 'sensitive' }))`. Configure registers it as `masquerade` in
  `start/kernel.ts`. No upgrade step; the function markers keep working.

- **Breaking:** `new LucidControlStore(client, options)` throws `E_MASQUERADE_INVALID_CONFIGURATION`
  (field `store`) instead of `E_MASQUERADE_UNAVAILABLE` for a transaction or read-only client, an
  unsupported dialect, an external connection pool or out-of-range retry options. Upgrade: code that
  caught `E_MASQUERADE_UNAVAILABLE` around the constructor catches
  `errors.E_MASQUERADE_INVALID_CONFIGURATION`.

- **Breaking:** Replace `masqueradeRoutes(router, options)` from `/http` with
  `runtime.registerRoutes(router, options)`, a method on `MasqueradeRuntime`. The options and the
  returned route group are unchanged; registration errors now name `registerRoutes`. Upgrade: in
  `start/masquerade_routes.ts`, write `import runtime from '@kevinjohn/adonisjs-masquerade/services/main'`
  and call `runtime.registerRoutes(router, { ... })`.

- `node ace configure` now does what it used to print: `--control-routes` adds the generated routes
  file to the `preloads` in `adonisrc.ts`, and `--banner` appends the status middleware to the router
  stack in `start/kernel.ts`. Upgrade: an application configured earlier keeps its own import and
  registration; when rerunning configure with `--force`, remove them so the routes and middleware
  are not loaded twice.

- **Breaking:** Replace the `/account-kit/middleware` subpath with one subpath per middleware, each a
  default export the application can lazy-import. Upgrade: in `start/kernel.ts`, import
  `@kevinjohn/adonisjs-masquerade/account-kit/managed_blocker_middleware` in `router.use([...])`,
  and replace a named `AccountKitAccountBlocker` import with
  `() => import('@kevinjohn/adonisjs-masquerade/account-kit/account_blocker_middleware')`.

- Export `RequestAdmission`, `RouteGuardSelection` and `EffectiveAccessTokensUser` from
  `@kevinjohn/adonisjs-masquerade/types`; they appear in public signatures. No upgrade step.

- **Breaking:** Remove the deprecated `NativeAuthority.securityStamp(user)` method. `defineConfig`
  now rejects an authority that has it (field `authority`), and the `authority.securityStamp`
  setup field is gone. Upgrade: delete `securityStamp` from a custom authority and return the stamp
  from `inspectAccount(id)`; native adapter options keep their `securityStamp` callback.

- Keep optional Lucid types under `/types/lucid`, use class instances for native adapters, and align public examples and setup with the package conventions. Rename logger diagnostics to `DiagnosticEntry`.

- Keep distinct Account Kit integration (`account_kit`) and browser demo (`account_kit_demo`) overlays; remove the obsolete `with_account_kit` fixture.

- Generate separate Lucid migrations for modes and events, each with its own `tableName`. Replace
  the aggregate schema helpers with `createMasqueradeModesTableV1` and
  `createMasqueradeEventsTableV1`, which define one table each.

- Move package implementation and public subpath entries under `src/`, preserving export keys.

- Read example demo settings through configuration, protect production migrations from rollback,
  and declare foreign-key targets and deletion behavior explicitly.

- Releases reuse the successful `checks.yml` push or manual run for the exact commit on `main` before
  building and validating the release archive.

- Rename the package callbacks from `policy` and `MasqueradePolicy` to `permissions` and
  `MasqueradePermissions`. Resolve `MasqueradeCallbackRegistration` by class instead of
  `masquerade.callbacks`. Bind custom adapters with `NativeAdapter` from `/native` instead of
  `masquerade.native`. Update diagnostic category filters from `policy` to `permissions`.
- `defineConfig` returns an AdonisJS config provider. Keep it as the default export of
  `config/masquerade.ts`. The store callback receives the application when the store opens.
  Standalone callers of `createMasqueradeService` pass their configuration object directly.
  Invalid config fields raise AdonisJS `InvalidArgumentsException` with the configuration key.
- Import types previously exported from `/native`, `/account-kit`, `/http`, and
  `/plugins/api_client` from `@kevinjohn/adonisjs-masquerade/types`. This includes
  `MasqueradeRoutesOptions`, `MasqueradeAuditFields`, and the API client option and target types.
  Import `LucidControlStoreOptions` and `LucidControlClient` from `/types/lucid` or `/stores/lucid`.
  Import the booted runtime
  from `/services/main` instead of injecting the `MasqueradeRuntime` class.
- Replace `masqueradeContext(ctx, next)` with the context middleware subpath or call
  `new MasqueradeContextMiddleware().handle(ctx, next)` in a wrapper. Replace
  `shareMasquerade(ctx)` with `masqueradeEdge.share(ctx)`,
  `masqueradeAuditFields(ctx)` with `masqueradeAudit.fields(ctx)`, and
  `assertControlStoreConformance(createStore)` with `controlStoreConformance.assert(createStore)`.
- Configure creates scaffolds and registers providers and commands. Apply the printed Auth and
  middleware steps. Omit the retired `--no-wire` flag. Use `--control-routes` to draft the control
  route and limiter files, then import the reviewed route file from the host routes preload.
- Pass an application `logger` explicitly in `defineConfig` to receive transition and diagnostic
  records. Enable package diagnostics with `NODE_DEBUG=adonisjs:masquerade`.

- Validate example controller inputs with VineJS and retain the request context through container
  injection. Keep HTML form feedback in a dedicated transition service.

## 0.7.1 - 2026-11-25

- Require Account Kit `0.8.0` exactly. Verify its published archive in the compatibility demo.
- Wait for demo setup fixture processes to disappear before asserting cleanup.

## 0.7.0 - 2026-11-24

- Require Account Kit `0.7.0` exactly. Verify its published archive in the compatibility demo.
- Bind the runtime under the `MasqueradeRuntime` class as well as `masquerade.runtime`, so a host service can take it through its constructor with `@inject()`.
- Breaking: replace the root `MasqueradeError` and `errors.MasqueradeError` constructors with
  `errors.E_MASQUERADE_UNAUTHENTICATED`, `errors.E_MASQUERADE_NOT_ALLOWED`,
  `errors.E_MASQUERADE_ACTION_BLOCKED`, `errors.E_MASQUERADE_ALREADY_ACTIVE`,
  `errors.E_MASQUERADE_CONTEXT_CHANGED`, `errors.E_MASQUERADE_INVALID_INPUT`,
  `errors.E_MASQUERADE_CONTEXT_REQUIRED` and `errors.E_MASQUERADE_UNAVAILABLE`. Pass `blockedBy`
  directly to `errors.E_MASQUERADE_ACTION_BLOCKED`. Use `isMasqueradeRequestError` from
  `/http` to recognise any package request exception in an application handler.
- Breaking: replace the root `MasqueradeSetupError` and `errors.MasqueradeSetupError` constructors
  with `errors.E_MASQUERADE_INVALID_CONFIGURATION(field)` and
  `errors.E_MASQUERADE_INVALID_STORE(field)`.
- The stop, prune and uncertain-commit exceptions can be matched with
  `errors.E_MASQUERADE_STOP_PROGRESS`, `errors.E_MASQUERADE_PRUNE_PROGRESS` and
  `errors.E_MASQUERADE_UNKNOWN_COMMIT`. Their stable code remains `E_MASQUERADE_UNAVAILABLE`.
- Add TypeScript usage examples to public API documentation.

## 0.6.1 - 2026-11-24

- Provide fixed v1 schema helpers for fresh migrations and preserve existing migration files during forced configure.
- Report prune progress failures once through Ace while preserving the original error and confirmed counts.
- Align internal control, guard and route-classification names with their behaviour and update the affected story flows.
- Share Account Kit managed route classification across the integration.
- Require Account Kit `0.6.1` exactly. Verify its archive in the compatibility demo.

## 0.6.0 - 2026-11-23

- Require Account Kit `0.6.0` exactly.

### Added

- Add `MasqueradeCallbackRegistry`, bound as `masquerade.callbacks`, so an application provider can
  register `native` and `policy` instead of importing them into `config/masquerade.ts`.
  `MasqueradeConfig.authority` and `.policy` become optional; without `authority`, the runtime uses
  the native adapter's. When the application does not bind `masquerade.native`, the provider binds
  the registered `native`; a hand-bound `masquerade.native` keeps working.
- Add a read-only `context` to `EffectiveSessionGuard` and `EffectiveAccessTokensGuard`: the
  view-as context admitted by `authenticate()` when the route selected that effective guard, and
  `undefined` otherwise.

## 0.5.2 - 2026-11-23

- Require Account Kit `0.5.2` exactly.

### Added

- Export the context middleware class as the default export of
  `@kevinjohn/adonisjs-masquerade/masquerade_context_middleware`. Configure registers this import
  in new installs instead of generating `app/middleware/masquerade_context_middleware.ts`. The
  `./http` default export and existing generated wrappers keep working, and configure reruns still
  recognise them.
- Export `MasqueradeErrorCode`, `MasqueradeBlockedBy`, `MasqueradeSetupErrorCode` and
  `MasqueradeSetupErrorField` from `@kevinjohn/adonisjs-masquerade/types`; the root exports are
  unchanged.
- Generate API reference pages for the three Account Kit entry points and link them from the
  reference index.

### Changed

- Describe the `report` and `enforce` context-check modes separately, including how each treats a
  read carrying a stale token, and use lazy controller imports in the README and example routes.

### Fixed

- Log the effective guard, raw guard and expected and actual driver when a cross-wired guard
  refuses an effective-route request, and log a guard construction failure instead of hiding it.
  The `503 E_MASQUERADE_UNAVAILABLE` response is unchanged. The boot error for mismatched
  transport metadata now names the adapter registered for the raw guard.
- Configure reports a Lucid migration path that is not a directory as a one-line error with exit
  code 1 instead of throwing, and prints application-relative paths in its migration and skipped
  wiring messages.

## 0.5.1 - 2026-11-22

- Require Account Kit `0.5.1` exactly.
- Configure reads named database exports and reuses an existing Masquerade migration at its original path across the default connection’s migration directories.

## 0.5.0 - 2026-11-21

- Require Account Kit `0.5.0` exactly.
- Compare known native transport registration metadata at boot. Validate the concrete raw guard
  and effective wrapper on applicable requests before reading mode state, so invalid wiring can
  first surface on a live request.
- Export `MasqueradeContextMiddleware` from `@kevinjohn/adonisjs-masquerade/http` and declare the
  provider's typed Masquerade transition events.
- Configure honours custom directories declared in `adonisrc.ts` for generated files, conflict
  preflight and host wiring.
- Document and verify the package user stories and implementation flows.

## 0.4.3 - 2026-11-21

- Require Account Kit `0.4.2` exactly.

## 0.4.2 - 2026-11-20

- Report observable Account Kit account blocker registrations on host-owned routes.

- Add `resolveView(request)` for custom status screens that need an admission-aware mode and token.

- Use inspected account stamps for mode start and continuation. The legacy custom authority method is accepted but unused. Native adapter stamp options continue to build snapshots.

- Narrow `ResolvedContext` on `isMasquerading`. Active fixtures now require a mode ID and access level. Consumers extending the former interface can use a type intersection.

## 0.4.1 - 2026-11-19

- Configure preserves starter-shaped auth configurations that use custom factories.
- Service creation validates required authentication and observer ports before opening the control store.
- Lucid preserves acknowledged transitions when a host pool hook fails during connection release.

- `masquerade:stop --all` reports confirmed stops and any uncertain transition when a later store operation fails.

### Changed

- Require Account Kit `0.4.1` exactly. Both SQLite compatibility profiles use the published archive.

## 0.4.0 - 2026-11-17

- Request-serving stores can supply just the methods used by the request service. Operator commands
  validate the additional capabilities they use, and prune reports confirmed progress on failure.
- SQLite returns its pool checkout before waiting to retry a busy write.
- The store conformance suite races valid starts and stops the winner. The memory test store
  enforces retained audit event ID uniqueness, as the SQL store does.
- Combined example choosers explain their 50-account limit. The hypermedia workspace updates
  its expiry controls when a document is restored from browser history.
- The Account Kit guide documents the single transport supported per configured instance.
- Maintainer check and consumer runners share process cleanup while retaining their timeout policies.

## 0.3.0 - 2026-11-17

### Changed

- Require Account Kit `0.4.0` exactly. Align the pinned release artifact and examples with this release.
- Isolate destructive native-session and combined API example tests from ordinary demo databases;
  PostgreSQL matrix runs use owned schemas and explicit test targets.

### Fixed

- `node ace configure` checks existing auth and middleware wiring, import bindings and guard order
  before reporting success; formatting preserves unrelated host string values. Invalid database
  configuration or package JSON now stops setup without guessing output paths.
- Audit-history recipes validate date and page filters and show current account names only for an
  exact stored ID and incarnation match.
- Store transitions reject mismatched end events and reasons; denied starts record the attempted
  target without borrowing the active mode's identity. Conformance checks verify applied IDs.
- Japa helpers reject malformed successful control responses and unsafe numeric IDs, and clean up
  only the mode they started.
- Native guard lookup failures retain their meaning; shared Edge status uses private, no-store
  cache headers, and provider readiness checks control route adapters.
- Ace commands use the Node environment, validate oversized stop arguments, and report when an
  all-mode stop scan makes no progress. Route coverage preserves order efficiently.
- Combined workspaces retain stop controls for expired modes, bound account chooser loading, and
  clear identity-bearing history after account transitions.
- Local check profiles and recipe selection now describe their actual coverage. Account Kit example
  Vite servers use an OS-assigned port and wait for their own listener.

## 0.2.9 - 2026-11-14

### Changed

- `masqueradeContext` refuses a GET, HEAD or OPTIONS request whose `X-Masquerade-Context` header
  is stale with `E_MASQUERADE_CONTEXT_CHANGED` (409). Under report enforcement it logs the request
  instead. A safe request without the header is unchanged.

## 0.2.8 - 2026-11-09

### Changed

- Require Account Kit `0.3.4` exactly.
- Examples: the Account Kit API example uses integer user IDs and a `users` table, matching
  Account Kit's defaults-only example. Remove the table and ID type environment switches from
  its model, controllers, migrations and compatibility assertion.

## 0.2.7 - 2026-11-08

### Changed

- Require Account Kit `0.3.3` exactly. The Account Kit examples take its 0.3.3 example changes.
- Docs: refusing operator targets is a recommended default, not a requirement. The policy recipe
  (`docs/recipes/who-can-masquerade.md`) shows how to allow them for view access, and the tradeoff.
  The 0.2.0 upgrade note is a recommendation in the same way. The examples keep refusing operator
  targets. Closes #296.

## 0.2.6 - 2026-11-08

### Changed

- Examples: the API example's default operator is `operator@example.com`, as in the other
  examples built on Account Kit, so the starter examples sandbox shows one address in every app.

## 0.2.5 - 2026-11-08

### Added

- An Inertia Vue example built on Account Kit's Inertia Vue example, in
  `examples/with_account_kit/inertia_vue`, for the starter examples sandbox.

## 0.2.4 - 2026-11-08

### Added

- `AccountKitAccountBlocker` middleware for host-owned native account routes, using the same
  raw-actor active-mode check as the managed Account Kit blocker.

### Fixed

- Block native account operations while masquerading in the API, Hypermedia and Inertia React
  Account Kit examples, keeping logout and Masquerade controls available. Closes #311.

## 0.2.3 - 2026-11-08

### Changed

- Require Account Kit `0.3.2` exactly.

### Added

- Examples: an Account Kit API example with CI checks for packing, installation, migrations,
  formatting, linting, types, build and HTTP tests.

### Fixed

- Examples: the Inertia React `.gitignore` describes `vendor` as a packed package build, matching Account Kit, so the starter examples sandbox merges it without a conflict. Closes #308.

## 0.2.2 - 2026-11-07

### Added

- Examples: Account Kit's Hypermedia and Inertia React starter examples with Masquerade added, in
  `examples/with_account_kit/`. An operator listed in `MASQUERADE_OPERATOR_EMAILS` can act as
  another account through Account Kit's adapter. They feed the
  [starter examples sandbox](https://github.com/Kevinjohn/oss-adonisjs-starter-examples);
  `pnpm test:with-account-kit` checks them.

## 0.2.1 - 2026-11-07

### Changed

- Support Account Kit `0.3.1`. The optional `@kevinjohn/adonisjs-account-kit` peer now declares
  `0.3.1` in place of `0.3.0`. Account Kit hosts install the `0.3.1` release tarball. Account Kit
  `0.3.1` changes only its development dependencies.

## 0.2.0 - 2026-11-06

### Added

- Recipes: a step-by-step path from the AdonisJS 7 Hypermedia starter kit to a working support
  page, plus recipes for policies, route markers and context tokens, and ending modes when an
  account changes. A terms page explains the vocabulary, and each example README lists the files
  to copy.

### Changed

- Support Account Kit `0.3.0`. The optional `@kevinjohn/adonisjs-account-kit` peer now declares
  `0.3.0` in place of `0.2.0`. Account Kit hosts install the `0.3.0` release tarball. Account Kit
  `0.3.0` has its own breaking changes; see its release notes.
- The example apps and the Vue and Account Kit guide policies refuse a target that is itself an
  operator. Before, an operator could start a mode, including edit access, for another operator.
  If you copied an example policy, add `!target.user.masqueradeOperator` (or your equivalent) to
  `canMasquerade` and `canEdit`.
- The testing guide recommends `truncate()` over `withGlobalTransaction()`: on SQLite, requests
  that read the Masquerade tables hang inside a global transaction.
- `pnpm demo` requires Node 24, matching `.nvmrc`; it now refuses Node 25 and later.
- The effective guards refuse an active-mode identity with 503 unless `masqueradeContext` ran for
  the request, so view-only, `sensitive()` and context checks cannot be skipped by a missing or
  misplaced middleware.
- Boot fails when an effective guard wraps a different native driver from its raw guard, and the
  provider refuses at ready to start with `masqueradeRoutes` mounted on an effective guard.
- `retention.days` is capped at 36,500. Reasons also reject lone surrogates, bidirectional
  controls, invisible separators and line or paragraph separators.
- New installs create the mode tables with a primary key on the owner columns. Existing tables are
  unchanged.
- Configure lists `start/masquerade_routes.ts` and `start/masquerade_limiter.ts` as conflicts when
  wiring, refuses a host without `#models/user`, writes the migration to the default connection's
  migrations folder, wires the context middleware before auth, and fails when a wiring codemod
  fails. `@adonisjs/assembler` is an optional peer.
- `pnpm lint` fails on warnings, and test runs that execute no tests fail.
- The Inertia React example moves to `@adonisjs/inertia` 5 and `@inertiajs/react` 3, matching the
  Vue example and Account Kit. The package is unchanged. To upgrade an app built from the example:
  - Set `@adonisjs/inertia` to `^5.0.1` and `@inertiajs/react` to `^3.7.1`, and add
    `@inertiajs/core` `^3.7.1`.
  - Remove the `@adonisjs/inertia/vite` plugin from `vite.config.ts`; v5 no longer ships it.
  - In `inertia/app.tsx`, type the page glob as `{ default: ResolvedComponent }` and return
    `page.default` from `resolve`.
  - Mark the layout's `<title>` with `data-inertia`.
  - Return flash messages from the Inertia middleware's `flash()` method and read them from
    `usePage().flash`. As shared props they stay in history state, and Back shows them again.
  - Tests that parse page data read the `<script data-page="app" type="application/json">` tag
    instead of the `data-page` attribute.

### Fixed

- Account Kit answers a non-canonical target ID with the generic denial instead of 503, so the
  difference no longer reveals which accounts exist.
- `masqueradeAuditFields` and Edge status no longer run admission on raw or unclassified routes.
- A failed PostgreSQL rollback retires only the lost connection instead of the write pool.
- A PostgreSQL serialization failure or deadlock is a compare-and-swap conflict. The control store
  contract and conformance suite check revisions, event kinds and copies of committed rows, and the
  memory store validates rows like the Lucid store.
- A start denial records the requested target and access, and is recorded against the idle row
  when the start cleared a lapsed mode. Stopping a lapsed mode records expiry.
- `masquerade:stop` and prune refuse a clock past year 9999; prune runs event retention before
  expiry.
- Blank optional form fields take their defaults instead of failing validation. The generated form
  controller refuses to run on an effective guard.
- After a raw session logout in the same request, the effective guard no longer reports the
  admission memoized earlier.
- The API client plugin keeps a context token the test set, and its teardown tolerates a removed
  operator.
- Examples: the Account Kit fixture gates its `/support` routes, `.env.example` leaves `APP_KEY`
  empty, the Inertia apps register the Masquerade commands, Vue's dashboard uses the effective
  guard, and Edge component text props are escaped.
- Select the greatest compatible stable peer version independently of registry result ordering in both compatibility harnesses.
- Validate React example login fields before credential lookup.
- Hide stale Vue workspace customer identity during revalidation and preserve explicit safe recovery when validation fails or expires.
- Count expected-failure regression cases as executed tests in changed-file checks.
- Preserve demo, changed-check and consumer cleanup failures, bound owned process cleanup after interruption, and retain complete consumer output and command errors.
- Attempt PostgreSQL benchmark rollback, schema removal and client shutdown without hiding earlier failures.
- Report invalid service configuration as a configuration/unavailable diagnostic while preserving the setup exception and field.
- Preserve invalid-store setup errors from pruning instead of converting them to operational unavailability. Throwing store factories still report unavailability.

## 0.1.5 - 2026-11-03

### Changed

- Move the public provider import to `@kevinjohn/adonisjs-masquerade/masquerade_provider`. Update the
  provider entry in `adonisrc.ts` and any runtime type imports from
  `adonisjs-masquerade/providers/masquerade_provider`; the former subpath is no longer exported.

- Package renamed to `@kevinjohn/adonisjs-masquerade`. Migration: reinstall from the new
  tarball; replace `adonisjs-masquerade` with `@kevinjohn/adonisjs-masquerade` in imports; change the provider
  line in `adonisrc.ts` to `@kevinjohn/adonisjs-masquerade/masquerade_provider`.

- Support the scoped Account Kit `0.2.0`. The optional `@kevinjohn/adonisjs-account-kit` peer now
  declares `0.2.0` in place of the unscoped `adonisjs-account-kit` `0.1.4`. Account Kit hosts
  install the scoped `0.2.0` release tarball, replace `adonisjs-account-kit` with
  `@kevinjohn/adonisjs-account-kit` in imports and `adonisrc.ts` provider entries, and use the
  scoped name with `node ace configure`. Account Kit `0.2.0` has its own breaking changes; see its
  release notes.

- Breaking: `MasqueradeError` extends AdonisJS `Exception` and carries a stable `identifier`;
  `MasqueradeSetupError` extends `RuntimeException` instead of `TypeError`. The root export gains
  an `errors` namespace containing the two error classes.
- Breaking: invalid arguments at public entry points throw `InvalidArgumentsException` instead
  of `TypeError`, with the existing messages preserved.
- Breaking (types): observer and compare-and-set events accept transition kinds only;
  `recordControlOutcome` accepts `ControlOutcomeEvent`. Custom control stores may need narrower
  method signatures.
- Error JSON messages use the host request's `i18n` lookup at `errors.<code>` when present, with
  fixed English fallbacks. No translations, loader, or locale setting are shipped.
- The Account Kit demo's admission denial uses the `{ errors: [...] }` JSON envelope and keeps
  its existing HTML recovery pages.
- Runtime and command logger adapters add fixed English messages for transitions, diagnostics,
  and observer failures.
- Test fixtures reject unsupported `DB_CLIENT` values, and the test runner shares Account Kit's
  timeout for V8 coverage instrumentation.

## 0.1.4-alpha - 2026-11-03

- Support Account Kit `0.1.4`. The optional `adonisjs-account-kit` peer now declares `0.1.4` in
  place of `0.1.3`, and the Account Kit consumer matrix, demo and guide use the `0.1.4` GitHub
  release artifact. All 16 floor/latest SQLite/PostgreSQL cells pass for both strategies with
  session management on and off. No runtime code changed.

## 0.1.3-alpha - 2026-11-02

- Dependency update scans now fail on operational GitHub release lookup errors before creating
  or editing issues, and use pnpm for package repository metadata.
- `pnpm check` and the `checks` workflow now start with `pnpm format:check`, which runs
  `prettier --check` on the files git tracks, so formatting fails before lint and the tests run.
  Untracked local files are not checked. Edge templates and the Edge client guide are
  excluded because `prettier-edge` adds blank lines on every pass.
- The `dependency-issues` workflow now opens minor and major update issues monthly instead of
  weekly. Dependabot still opens patch pull requests weekly.
- Shorten the README to the pitch, install, a route example and links to the guides.
- Pin the repository and examples to TypeScript 5.9.3.

## 0.1.1-alpha - 2026-10-27

Alpha patch, distributed as a GitHub prerelease with the packed tarball attached. Not published to
a package registry. No runtime code changed from `0.1.0-alpha.1`.

- Support Account Kit `0.1.3`. The optional `adonisjs-account-kit` peer now declares `0.1.3` in
  place of `0.1.1`, and the Account Kit consumer matrix, demo and guide use the `0.1.3` GitHub
  release artifact. All 16 floor/latest SQLite/PostgreSQL cells pass for both strategies with
  session management on and off. No runtime code changed.

## 0.1.0-alpha.1 - 2026-10-27

First alpha, distributed as a GitHub prerelease with the packed tarball attached. Not published to
a package registry. Expect breaking changes before 1.0; no independent security review yet.

- Account-wide support mode for AdonisJS 7: an authorized actor uses the application as another
  user for a fixed time while staying authenticated as themselves.
- Native session and opaque access-token guards, with the actor on the raw guard and the effective
  user on business routes.
- View-only by default, per-start **Can edit** gated by `canEdit`, and `sensitive()` routes that
  stay blocked while a mode is active.
- `node ace configure adonisjs-masquerade` scaffolding, Lucid control store for SQLite and
  PostgreSQL, audit ledger, and the `masquerade:routes`, `masquerade:status`, `masquerade:stop`
  and `masquerade:prune` commands.
- Optional Edge banner and form-controller scaffolding, a Japa API client plugin, and an Account
  Kit integration preview.
- Runnable fictional demos: native session with Edge, Inertia React, Inertia Vue and Account Kit.

### Development history

- Add `pnpm check:changed [base]`, which runs only the checks that a branch's changed files need.
- Reject package control handlers whose selected guard is not raw, and flag effective-guard control routes in `masquerade:routes`.
- Export `stampFrom` to build deterministic security stamps from host-selected account fields.
- Pull request CI now runs only lint, typecheck, build, the built-export test and coverage. The demo
  launcher, recipe, Account Kit demo, browser suite and Inertia examples move to a new `e2e`
  workflow that runs on pull requests touching `examples/`, `http/`, `stubs/` or `docs/guide/`,
  nightly and before release, with Chromium cached. The Account Kit consumer matrix moves to a
  nightly and release-only `account-kit` workflow, and the docs build runs only when `docs/`
  changes. A new push cancels the stale pull request run.
- The package tarball now contains only the build output, README, licence, changelog and security
  policy. The guides are no longer packed; read them on the documentation site or GitHub.
- Make `pnpm test:consumer` rebuild and repack the package before installing it, and stop when
  the build or pack fails, so a failed build can no longer leave an older tarball to be tested.
  `--package=<path>` still installs the given tarball as is.
- Move the design documents to `docs/design/` and the integration notes for code agents to
  `docs/guide/agents.md`, which is now part of the documentation site.
- Rename the repository to `Kevinjohn/oss-adonisjs-masquerade` and move the documentation site to
  <https://kevinjohn.github.io/oss-adonisjs-masquerade/>. Old repository links redirect; the old
  documentation address does not. The design documents are now `PRD-masquerade.md` and
  `SPEC-masquerade.md`.
- Add `node ace masquerade:status` to list active modes and `node ace masquerade:stop --actor <id>`
  (or `--all`) to end them from the server, audited as `invalidated` with the `operator_stopped`
  outcome code. Adds `activeBatch({ limit })` to the `ControlStore` contract: custom stores must
  implement it to pass the updated conformance suite.
- `node ace configure adonisjs-masquerade` now wires starter-kit hosts: it rewrites a
  starter-shaped `config/auth.ts` to reuse the generated user provider and default to the effective
  guard, inserts the context middleware after `initialize_auth`, and, when `@adonisjs/limiter` is
  configured, generates and preloads the control routes and limiters. Other shapes are left
  unchanged with the manual step printed. `--no-wire` keeps the previous print-only behaviour.
- Add opt-in `configure --banner` scaffolding for editable host-owned Edge status UI and middleware
  that shares the safe mode projection with Edge and Inertia on authenticated effective routes.
  The package continues to ship no runtime UI; the host owns target labels, layout, and copy.
- Add opt-in `configure --form-controller` scaffolding for host-owned Edge form redirects and typed
  flash results while retaining JSON responses for API clients. Combined with `--banner`, the
  generated Stop form redirects through the host controller.
- Add `masqueradeRoutes(router, options)` to `adonisjs-masquerade/http`. It mounts status, start
  and stop on `MasqueradeController` behind the raw guard's named `auth` middleware, with separate
  start and stop limiters, and throws at registration when the guard, auth middleware or either
  limiter is missing. The native-session example, the usage and setup guides and the configure
  instructions use it.
- Document listener recipes for chat alerts and a dedicated log sink on masquerade transition
  events, checked against a listener module that the native-session example type-checks.
- Add `adonisjs-masquerade/plugins/api_client` with `masqueradeApiClient()`, a Japa API client
  plugin whose `request.loginAs(actor).masquerading(target, options)` starts a real mode through the
  host's control routes, sends the context token on unsafe requests and stops the mode afterwards.
  `@japa/api-client` is a new optional peer dependency.
- Split the usage guide into the support journey, Edge forms, error recovery, and audit and history
  pages.
- Add `masqueradeAuditFields(ctx)` to `adonisjs-masquerade/http`, returning the safe actor and
  effective identity fields to spread into a host business audit record, and document a host-owned
  page for reviewing the `masquerade_events` ledger.
- Make the start reason optional by default with a `reason: 'optional' | 'required'` config
  option. An optional start without a reason stores a null reason on the active row and omits it
  from the audit event; `'required'` keeps the previous behaviour. Custom stores must accept a
  null reason on active rows to pass the updated conformance suite.
- Document setup, support workflow, persistent local data, and reset for the Account Kit demo.
- Add a prerelease Account Kit integration preview pinned to GitHub release artifact `0.1.1`, with installation instructions, optional adapter, actor and target admission gates, managed-route blocker, route report, and floor/latest SQLite/PostgreSQL matrix evidence for both strategies. Public registry publication remains a separate release step.
- Add view-only-by-default starts with optional per-start edit access gated by `canEdit`, include
  `access` in active mode and audit projections, and return typed `blockedBy` details for blocked
  actions. Add nullable `access` columns to the mode and event tables by editing the unpublished
  create migration in place; recreate existing demo and example databases before running the
  updated package. Custom stores must persist access and reject event/row access mismatches to
  pass the updated conformance suite. Examples now offer View only and Can edit at start and
  explain blocked actions in host-owned pages.
- Add a runnable bearer API lifecycle to the native-session example, including token issuance,
  effective customer reads, shared browser mode, stop, and native revocation.
- Add v1.1 opaque access-token authentication that shares account mode with native sessions and
  requires an explicit per-token `masquerade` ability on integrated routes.
- Add a runnable Inertia Vue support workflow, integration guide and packed-example checks.
- Add a runnable Inertia React support-workflow example with context-bound forms and recovery.
- Add a same-origin session JSON client for the fictional support workflow and customer actions.
- Add a one-command launcher for the fictional native-session demo, preserving existing local configuration and data.
- Add an illustrated masquerade walkthrough captured from the fictional native-session demo.
- Organize adoption guidance by integration task and add safe troubleshooting paths.

Add documentation, native-session recipe, and browser checks to pull-request validation.

Organize the README and documentation landing page around the demo, integration guides, and
security and operations paths.

Map supported package imports to generated API symbols and remove edit links from generated pages.

Add a fresh native-session host recipe check for the documented wiring and SQLite/PostgreSQL HTTP journey.

Exercise the native-session support workspace in isolated browser journeys, including stale forms,
account-wide sessions, expiry and recovery.

Document the native-session support-mode journey with JSON controls, Edge adapters, business guards and recovery guidance.

Add a browser support workspace to the native-session example, with raw status and stop recovery,
customer-scoped read and reversible preference, and a sensitive-action denial.

Attach independent actor-keyed rate limits to native-session start and stop controls.

Expand native-session setup guidance for additive auth wiring, provider sharing, and policy callback lifecycle.

Distinguish name-inferred host controls from positively recognized package controls in the route
coverage report.

Add repeatable local demo setup with a fictional operator, two customers and a bounded reset
command.

Separate native-session application routes and configuration from explicitly enabled test probes.

Log bounded, privacy-safe diagnostics for core operational failures and control denials.

Add stable field-aware setup diagnostics for invalid configuration and store contracts.

Preserve the native session unauthorized error when `getUserOrFail()` follows an unsuccessful
effective guard authentication attempt.

Point the PostgreSQL helper diagnostic to the documented external-server test instructions.

Pass package errors to the host exception handler and retain generic JSON responses as the default.

Return unavailable without writing a contradictory denial when idle-stop audit acknowledgement fails.

Allow native-session flash alerts to opt out of the five-second auto-dismiss timeout while
preserving their delayed reveal and manual dismissal behavior.

Render native-session production error pages when unmatched requests have no initialized auth or
session context, preserving the original HTTP status.

Fix the native-session example dashboard's logout form so authenticated pages render successfully,
and render its production error pages through the registered marketing layout.

Add a fail-closed configure scaffold, setup and security guides, a complete requirement ledger,
and an isolated packed-consumer harness for the supported dependency floor and latest versions
on SQLite and PostgreSQL.

Add the native session authority and effective guard, HTTP controls, route markers, context
enforcement with a report mode, safe Edge helpers, and the `masquerade:routes` coverage report.

Add the Lucid control store for SQLite and PostgreSQL, a portable migration schema, and the
`masquerade:prune` command for bounded expiry and audit retention housekeeping.

Add the core state machine, revision-bound context tokens, hashed security stamps, fixed expiry,
policy checks, atomic memory store and control-store conformance helpers. Keep mode and audit
projections separate from user records and isolate observer failures from committed transitions.

Reject malformed UTF-16 in provider identifiers, account incarnations and security stamps, and
reject control-store transitions whose audit event does not match the committed owner and row.

Add a native-session starter fixture that proves the effective guard, raw actor identity,
lazy Bouncer resolution, silent authentication, native error rendering, Japa login and operator
isolation before package implementation.

Repository scaffold. No package behaviour yet; see [DEVELOPMENT-PLAN.md](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/docs/maintainers/design/development-plan.md) for
the milestones.
