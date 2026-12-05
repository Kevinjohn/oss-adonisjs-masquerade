# Review the route coverage report

The [API entry-point map](https://kevinjohn.github.io/oss-adonisjs-masquerade/reference/index#supported-package-imports) links the report command
under `@kevinjohn/adonisjs-masquerade/commands` and the `sensitive` and `allowMutation` markers under
`@kevinjohn/adonisjs-masquerade/http`.

Run the Ace report after routes and middleware have been registered:

```sh
node ace masquerade:routes
```

The report groups routes by matched authentication guard and shows the request method, route markers,
and a coverage label. Use it during operator verification alongside the host's route definitions.
Diagnostics leave startup, authentication and route execution unchanged.

The report and the global Account Kit blocker use the same route-name rule. When the Account Kit
provider is registered, the command verifies blocker installation and route registration itself,
and a failure prints its reason and exits 1. After that verification, the report labels
`accountKit.account.credential.revoke` and `accountKit.auth.csrf` as `Account Kit managed (exempt)` and other
`accountKit.*` routes as `Account Kit managed (blocked while active)`. Before verification, the
report labels every `accountKit.*` route `UNCLASSIFIED` with a missing or unverified blocker note.
Account Kit's `except` option omits endpoints from both mounting and registration. A host-added
`accountKit.*` route absent from registration fails provider validation. See the
[integration guide](account-kit.md).

On a host-owned route, `(account blocker AccountKitAccountBlocker registered)` means the report resolved a named
middleware entry to the package's exact `AccountKitAccountBlocker` class. Custom aliases are
supported. For example:

```text
  PATCH              /account/profile [RAW-GUARD BUSINESS MUTATION] (account blocker AccountKitAccountBlocker registered)
```

Treat an unmarked host route as unverified for this blocker. Inspect wrappers and unresolved
middleware manually. The label confirms registration; review execution order and behaviour in the host.

## Coverage labels

- `CONTROL` means the report positively recognised a Masquerade controller handler. Check that the
  route is mounted on the intended raw session guard and has the host protections required for that
  endpoint. A package control route behind an effective guard is flagged with a reminder to use the
  raw guard. The controller also fails closed with `E_MASQUERADE_UNAVAILABLE` if the selected guard
  is not raw.
- `POSSIBLE CONTROL (name-inferred; review handler)` means the host assigned an exact recognised
  route name such as `logout`, `auth.logout`, or `session.logout`. The report inferred intent from
  the name; it did not recognise the handler. A business or export handler with one of these names
  remains visible as a possible control until reviewed.
- `RAW-GUARD BUSINESS` means the route uses the raw actor guard or another non-effective guard and
  was not recognised as a control. Confirm that it is an intentional control or move business work
  behind the effective guard.
- `BUSINESS` means the route uses an effective guard. Review its `sensitive` and `allowMutation`
  markers against the operations it performs. `allowMutation()` identifies routes that may accept
  ordinary writes in edit mode; it does not grant edit access or target authorisation. View mode
  blocks unsafe actions before route configuration is disclosed.
- `UNCLASSIFIED` covers routes without a recognised guard selection and Account Kit managed
  routes whose blocker is missing or unverified. A route without named auth middleware can be
  intentionally public. When named auth selects no usable guards or names an unregistered
  guard, the runtime refuses the route and the report gives the reason. See
  [security](security.md#authorisation-and-route-coverage).

The `unresolved handler` flag means a possible controller reference could not be loaded or resolved
by the report. The `unsupported mixed effective/non-effective guards` flag means one route lists
both kinds of guard. The `effective guards wrap different raw guards` flag means one
route lists effective guards that wrap different raw guards, such as a session guard and an
access-token guard; give each route one effective guard. Resolve either case by inspecting the registered handler and route definition.

`business marker needs compatible effective auth` identifies a route marked with `sensitive()` or
`allowMutation()` that lacks recognised effective auth middleware or selects incompatible guards.
The report checks `sensitive()`, `allowMutation()` and the named `masquerade` middleware, including
markers inherited from a route group. For example, an unclassified route with
`.use(middleware.masquerade({ marker: 'allowMutation' }))` produces:

```text
  PATCH              /preferences [UNCLASSIFIED MUTATION] (allowMutation,business marker needs compatible effective auth)
```

Mount marked business routes on the appropriate effective guard with
`.use(middleware.auth({ guards: ['web_effective'] }))`, using the application's guard name.

## Verify coverage in a deployment check

Run the same command with `--verify` to exit with status 1 when a route requires review. It reports
unmarked host routes outside the effective guard as well as marked ones. Inspect each reported host
handler and move business work to the effective guard. For a reviewed public route, authentication
action or raw operator control, pass a repeatable `--allow-outside-effective` flag with the exact
domain, comma-separated methods and registered pattern printed in the diagnostic.

```sh
node ace masquerade:routes --verify \
  --allow-outside-effective 'root GET,HEAD /login' \
  --allow-outside-effective 'root POST /login' \
  --allow-outside-effective 'support.example.test GET,HEAD /operator'
```

`root` is the router's default domain. Keep the methods together as printed, including `HEAD` when
registered with `GET`. Copy parameterised patterns as printed. Each exclusion covers one committed
route and unused entries fail verification so policy stays aligned with the inventory. Review the
handler and middleware again if the work on an excluded route changes. Names such as `logout` only
suggest intent and still require an explicit exclusion if the route is outside the effective guard.

The verification mode accepts recognised Masquerade controls on one raw guard with a registered
native adapter and Account Kit routes after blocker verification. The report resolves string
controller registrations through the application importer. A business marker outside compatible
effective auth, mixed effective/non-effective guards, effective guards over different raw guards, empty or
unregistered named auth, an invalid package control guard or unverified Account Kit coverage fails
even when listed as an exclusion. The check
reads the committed router for the current environment. Review any environment-dependent route
registration in the environment you deploy. Host handler behaviour and middleware ordering still
require review.

## Review procedure

For each `POSSIBLE CONTROL`, inspect the registered handler and confirm whether it is actually a
login, logout, signup, or other host control action. Do not rely on its route name or URL. Resolve
every effective-guard flag on a package control route by mounting it with its raw actor guard. For
each `RAW-GUARD BUSINESS` and `UNCLASSIFIED` entry, trace the handler and choose the intended guard
based on the work it performs. For every `CONTROL` entry, confirm the recognised package handler,
raw guard, and the host's route protections. Resolve unresolved and mixed-guard flags before
treating coverage review as complete.

The report does not change authentication behaviour, validate arbitrary middleware semantics, or
prove that a route name describes its handler. Review the application route definitions and
middleware alongside the report as a release check.
