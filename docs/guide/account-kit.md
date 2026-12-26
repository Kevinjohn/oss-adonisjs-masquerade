# Account Kit integration

Masquerade 0.13.7 ships adapters for the Account Kit `0.18.0` GitHub release. Install the Account
Kit archive with pnpm:

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.18.0/kevinjohn-adonisjs-account-kit-0.18.0.tgz
```

Verify the downloaded archive against the SHA-256 published in the
[Account Kit 0.18.0 release notes](https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/tag/v0.18.0)
before installing it.

If the host uses admission, install Account Admission `0.11.0`, then run its configure command and
review `config/admission.ts` before applying migrations. If migrating an existing admission
installation, keep the existing `account_admissions` migration and data. Replace the old provider
and command loader in `adonisrc.ts`, then update the admission config and middleware. The
[Account Admission upgrade instructions](https://github.com/Kevinjohn/oss-adonisjs-account-admission/blob/v0.11.0/docs/guide/migrate-from-account-kit.md)
cover the config keys and error codes.

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/download/v0.11.0/kevinjohn-adonisjs-account-admission-0.11.0.tgz
node ace configure @kevinjohn/adonisjs-account-admission
```

Account Kit's HTTP integration requires the host-provided `@vinejs/vine` `^4.4.0` dependency. The
standard AdonisJS native-auth host already includes it.

Masquerade remains optional and core does not import Account Kit. The Account Kit integration
provides the native authority, checks the actor's configured credential, and installs middleware to
block managed account actions while a mode is active. Configure exactly one transport: the session
or access-token strategy selected by the Account Kit instance. One Account Kit host supports either a session-only configuration or an access-token-only configuration. Combining
both Masquerade transports in one host is unsupported.

## Run the local demo

The [Account Kit support demo README](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/examples/account_kit_demo/README.md)
walks through the fictional operator and customer workflow, including setup, support mode, and
local data reset. It requires Node.js 24 (24.11.1 or later), pnpm, JavaScript in the browser, and network access on
first run to fetch the pinned Account Kit release artifact. The demo is for local development.

## Configure the adapter

Create the Account Kit managed guard with the same strategy and guard name configured in Account
Kit. The session example below uses the host's raw session provider from the Masquerade setup guide.
For an `access_tokens` Account Kit configuration, use the same access-token provider as the host's
raw `api` guard and set the adapter's `ability` option as shown below.

```ts
// app/services/account_kit_guard.ts
import { createManagedGuard } from '@kevinjohn/adonisjs-account-kit/http'

export const managedGuard = createManagedGuard({
  strategy: 'session',
  name: 'web',
  loadUser: async () => (await import('#models/user')).default,
})
```

For the token strategy, use the host's configured token guard name (the example uses `api`) and
make the token user provider available from the same module used by the raw Auth guard:

```ts
// app/services/web_guard.ts (access_tokens variant)
import { tokensUserProvider } from '@adonisjs/auth/access_tokens'

export const accessTokenUserProvider = tokensUserProvider({
  model: () => import('#models/user'),
  tokens: 'accessTokens',
})
```

```ts
// app/services/account_kit_guard.ts (access_tokens variant)
import { createManagedGuard } from '@kevinjohn/adonisjs-account-kit/http'

export const managedGuard = createManagedGuard({
  strategy: 'access_tokens',
  name: 'api',
  loadUser: async () => (await import('#models/user')).default,
})
```

Use that exact `accessTokenUserProvider` instance in the host's raw `api` guard and in the
Masquerade adapter below. The [local fixture's Account Kit configuration](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/examples/account_kit/config/account_kit.ts)
shows how its Account Kit strategy selects the matching `web` or `api` name; the demo's
[admission configuration](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/examples/account_kit_demo/config/admission.ts)
shows the separate host-owned admission policy.

Use one adapter instance for the native binding and Masquerade configuration. This complete session
configuration uses Lucid for the control store; keep your host's existing schema, policy fields and
context-token rollout settings:

```ts
// config/masquerade.ts
import { defineConfig } from '@kevinjohn/adonisjs-masquerade'
import { accountKitAuthority } from '@kevinjohn/adonisjs-masquerade/account-kit'
import { LucidControlStore } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
import { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import { AccountAdmission } from '@kevinjohn/adonisjs-account-admission'
import app from '@adonisjs/core/services/app'
import { Database } from '@adonisjs/lucid/database'
import type User from '#models/user'
import { managedGuard } from '#services/account_kit_guard'
import { userProvider } from '#services/masquerade_user_provider'

export const nativeAdapter = accountKitAuthority<User>({
  namespace: 'support-accounts',
  incarnation: 'id',
  kit: () => app.container.make(AccountKit),
  managedGuard,
  provider: userProvider,
})
const accountAdmission = () => app.container.make(AccountAdmission)

export default defineConfig({
  authority: nativeAdapter.authority,
  permissions: {
    // Operators may support active customers. Refusing other operators is the recommended default.
    canMasquerade: async ({ actor, target }) =>
      Boolean(actor.user.masqueradeOperator) &&
      !target.user.masqueradeOperator &&
      Boolean(target.user.active) &&
      (await accountAdmission()).isAdmitted(target.id),
  },
  store: async () => new LucidControlStore((await app.container.make(Database)).connection()),
  contextEnforcement: 'enforce',
  retention: 'host-managed',
})
```

Refusing operator targets is a recommended default; see
[allow operator targets for view access](../recipes/who-can-masquerade.md#allow-operator-targets-for-view-access)
for the alternative.

This block is the session variant. For `access_tokens`, replace the provider import and adapter
options with the exact shared token provider and capability used by the raw token guard:

```ts
// config/masquerade.ts (access_tokens variant)
import { accessTokenUserProvider } from '#services/web_guard'

// Replace the session adapter export above with this variant.
export const nativeAdapter = accountKitAuthority<User>({
  namespace: 'support-accounts',
  incarnation: 'id',
  kit: () => app.container.make(AccountKit),
  managedGuard,
  provider: accessTokenUserProvider,
  ability: 'masquerade',
})
```

The fixture's [Masquerade configuration](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/examples/account_kit/config/masquerade.ts)
shows both variants selected from one environment flag. It imports the host's two raw providers from
`#services/web_guard`; adapt those imports to the exports in your Auth setup, keeping each provider
instance identical between the raw guard and `accountKitAuthority`.

The session example assumes the persisted User model has a canonical `id` primary key, an `active`
field used by Account Kit restriction and host policy, and a `masqueradeOperator` field used by the
sample start policy. Account Kit's Lucid user adapter, the managed guard's `loadUser`, and the Auth
provider must all resolve that same User row and return the same canonical ID. If your host uses a
different primary key, wire that model/provider consistently and adapt the policy fields. Use
`incarnation: 'id'` only if IDs are never reused; otherwise use an immutable per-account value that
changes on delete-and-recreate.

The `enforce` setting requires covered unsafe forms and clients to send context tokens; use `report`
while migrating existing forms. Bind `nativeAdapter` as `NativeAdapter` in one provider and set
`authority: nativeAdapter.authority` in the config. The provider pattern is:

```ts
// providers/masquerade_native_provider.ts
import { nativeAdapter } from '#config/masquerade'
import { NativeAdapter } from '@kevinjohn/adonisjs-masquerade/native'
import type { ApplicationService } from '@adonisjs/core/types'

export default class MasqueradeNativeProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.bindValue(NativeAdapter, nativeAdapter)
  }
}
```

Replace the sample model fields and policy with the host's persisted identity and authorisation
rules. `AccountAdmission` is the service from the host's Account Admission provider; it reads
the same admission configuration used by Account Admission's route middleware.

The adapter reads Account Kit's account snapshot and revision together. A missing, restricted or
inactive account is ineligible; an operational error fails closed as unavailable. The adapter does
not create a target credential. Account Kit's revision invalidates an active mode when credentials,
`changeRestriction`, or `sessions.revokeAll` changes it. Single-session logout/revoke and
`sessions.revokeOthers` do not advance that revision. A password change with `keepCurrent` can keep
the actor authenticated while the changed revision invalidates the mode on its next admission.

## Read the view-as context from the effective guard

After `authenticate()` on a route that selected it, the effective guard's `context` holds the
view-as context Masquerade admitted for the request: the actor, the effective account and, while
masquerading, the mode's ID and access. It is `undefined` before authentication and when the route
selected a raw guard or several guards. Each `authenticate()` clears it first.

```ts
const effective = auth.use('web_effective')
if (!effective.authenticationAttempted) await effective.authenticate()
const masqueradeContext = effective.context
```

## Keep admission gates in their proper places

Account Admission is separate from account restriction. `canAccess` controls whether an account
may authenticate; admission controls whether a signed-in account may use host routes. Keep
`canAccess` restriction-only.

For **actor admission**, resolve `AccountAdmission` from
`@kevinjohn/adonisjs-account-admission` and gate the host's Masquerade control and business routes before
the global `masqueradeContext` middleware. A route-level admission middleware is too late when
`masqueradeContext` runs globally first: active admission can read or invalidate the mode before the
route middleware runs. Use a host global middleware after Auth initialisation, scoped to the
explicitly named control and protected business routes. Keep Account Kit's own limited routes and
public authentication flows outside that scope. The example below wraps Account Admission's
`createAdmissionMiddleware` and uses route-name prefixes; change the prefixes to match the routes your
application protects. Every protected control or business route must have a name that matches one
of those prefixes; unnamed routes are outside this gate. For example, name a protected `/business`
route with `.as('business.customers')` when `business.` is in `protectedPrefixes`.

```ts
// app/middleware/account_kit_actor_admission_middleware.ts
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { createAdmissionMiddleware } from '@kevinjohn/adonisjs-account-admission'
import { managedGuard } from '#services/account_kit_guard'

const protectedPrefixes = ['masquerade.', 'token.masquerade.', 'business.']
const requireAdmission = createAdmissionMiddleware({ guard: managedGuard })

export default class AccountKitActorAdmissionMiddleware {
  async handle(ctx: HttpContext, next: NextFn): Promise<void> {
    const name = ctx.route?.name
    if (!name || !protectedPrefixes.some((prefix) => name.startsWith(prefix))) {
      await next()
      return
    }
    await requireAdmission.handle(ctx, next)
  }
}
```

The repository's Account Kit test fixture gates by path instead; either works when every protected control and business route is covered.

Place that middleware before `masqueradeContext` in `start/kernel.ts`. Then a denied actor receives
Account Admission's response before Masquerade reads the mode; the row stays untouched and can
resume after approval if no other condition changed. Use `changeRestriction` when revoking admission
must also advance the account revision and invalidate the mode.

For **target admission**, call `(await app.container.make(AccountAdmission)).isAdmitted(target.id)`
from the host's `canMasquerade` callback. Masquerade request checks call it at start and during every
active mode admission, so a target whose Account Kit admission is revoked is denied. Do not put the admission lookup
in `canAccess`.

## Install the provider and blocker

This repository’s configure hook registers `@kevinjohn/adonisjs-masquerade/masquerade_provider` for the core provider.

Register the Account Kit provider subpath and its global middleware in the host. The middleware
must run after session setup and `initialize_auth`, and before application middleware that calls
`auth.check()`. The provider validates the selected managed guard and checks the registered
`accountKit.*` routes against Account Kit's route registration. Startup fails if the guard or route
registration does not match.

Register the provider after Account Kit and Masquerade's core provider, and put the middleware after
Auth initialisation in the global router stack:

```ts
// adonisrc.ts: providers excerpt
providers: [
  // Keep the framework providers required by your strategy (including Lucid and limiter) in
  // their normal host order before the Account Kit provider.
  () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'),
  () => import('@kevinjohn/adonisjs-account-admission/admission_provider'),
  () => import('#providers/masquerade_native_provider'),
  () => import('@kevinjohn/adonisjs-masquerade/masquerade_provider'),
  () => import('@kevinjohn/adonisjs-masquerade/account-kit/provider'),
]
```

```ts
// start/kernel.ts: router middleware excerpt
import router from '@adonisjs/core/services/router'

router.use([
  // Session and Shield middleware...
  () => import('@adonisjs/auth/initialize_auth_middleware'),
  () => import('@kevinjohn/adonisjs-masquerade/account-kit/managed_blocker_middleware'),
  () => import('#middleware/account_kit_actor_admission_middleware'),
  () => import('@kevinjohn/adonisjs-masquerade/masquerade_context_middleware'),
  // silent_auth and other application middleware...
])
```

The `account-kit/managed_blocker_middleware` default export is the global blocker. Keep it in the router-wide
middleware stack so it covers every mounted route named `accountKit.*`. Account Kit's `except`
option removes an endpoint from its route registration, so that omitted endpoint is not mounted by
Account Kit. The remaining registered routes are still covered by the global blocker. A host-added
`accountKit.*` route that is absent from Account Kit's registration fails provider validation rather
than becoming an unprotected replacement. The provider verifies registration and blocker coverage
in its `ready` hook when the router has committed. Ace commands check only the guard there;
`masquerade:routes` runs the route check itself, so a coverage problem does not stop
`masquerade:stop` or any other command. Outside Ace, the provider's `boot` hook registers
`@kevinjohn/adonisjs-masquerade/account-kit/verify_routes_middleware` as server middleware, so the
same cached verification runs before any request reaches a route. If the router has committed
by `ready`, a failed check throws during startup. When verification is deferred, a failed
check returns `503 E_MASQUERADE_UNAVAILABLE` on every request. With valid registration and no
mounted `accountKit.*` routes, verification succeeds without requiring or recording a blocker. Each refused request logs an
error whose `reason` is `registration` (mounted routes differ from Account Kit's registration),
`blocker_missing` (a mounted `accountKit.*` route lacks the blocker) or `unexpected`. Import `managedRoutes` from
`@kevinjohn/adonisjs-account-kit/services/managed_routes` and call `managedRoutes.register(router, options)` outside any route group that has its own name: a group name prefix would
commit the routes as `<group>.accountKit.*`, which the blocker does not match, so startup fails with
`is not mounted`.

This prerelease targets Account Kit `0.18.0` (optional peer `0.18.0`). Historical matrix results cover the unscoped release for both strategies, with session
management on and off, on SQLite and PostgreSQL at the declared floor and latest compatible peers.
The scoped release is validated separately in the pull request that updates this dependency. Other Account Kit versions and MySQL are not tested; a second composed Masquerade transport is unsupported. The declared release resolves `configProvider` through
`@adonisjs/core`, so Ace starts under Core `7.0.0`.
The tested artifact hashes and matrix are recorded in the
[maintainer ledger](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/docs/maintainers/requirement-ledger.md#v12-account-kit-acceptance-t-kit-and-t-kit-http).

With an active mode, the global blocker prevents Account Kit's own password, identity, recovery,
session and other managed account operations from changing the operator's account while the UI
shows a target. It returns `403 E_MASQUERADE_ACTION_BLOCKED` with `blockedBy: 'sensitive'` before the
handler. This also applies to an authenticated raw-guard actor whose token lacks the Masquerade
ability. The blocker reads the existing Masquerade row and checks both accounts before blocking.

`accountKit.account.credential.revoke` and `accountKit.auth.csrf` are exempt. Credential revocation remains available so
the operator can end their native session or revoke the current access token. The CSRF endpoint remains available so a session client can
fetch a token and stop the mode. The blocker checks current route registration for both exemptions. These exemptions and unauthenticated managed requests pass
without a Masquerade store read. An authenticated request to another managed route reads the
actor's mode row. An unexpired mode blocks the request when both accounts remain eligible and
their security stamps match. Absent, idle, expired and invalidated modes pass. This check leaves
the row unchanged. A store or account inspection failure returns 503.

## Block host-owned account routes

The global blocker covers only Account Kit's registered `accountKit.*` routes. If your application
serves account operations from its own controllers, opt those routes in with the named
`AccountKitAccountBlocker`, the default export of
`@kevinjohn/adonisjs-masquerade/account-kit/account_blocker_middleware`.
It applies the same raw-actor active-mode check, regardless of route name or HTTP method:

```ts
// start/kernel.ts: add to router.named({...})
export const middleware = router.named({
  // Existing named middleware, including auth...
  accountKitAccountBlocker: () =>
    import('@kevinjohn/adonisjs-masquerade/account-kit/account_blocker_middleware'),
})
```

```ts
// start/routes.ts: host-owned native account controllers
router
  .group(() => {
    router.post('/account/password', [controllers.AccountPassword, 'update'])
    router.patch('/account/profile', [controllers.Profile, 'update'])
    router.delete('/account/social/:id', [controllers.SocialIdentities, 'unlink'])
    router.post('/account/invitations', [controllers.Invitations, 'send'])
  })
  .use(middleware.accountKitAccountBlocker())
  .use(middleware.auth({ guards: ['web'] })) // Use the adapter's raw guard; e.g. 'api' for tokens.

// Keep logout outside the blocked group, on the raw guard.
router.post('/logout', [controllers.Session, 'destroy']).use(middleware.auth({ guards: ['web'] }))
```

Keep session setup and `initialize_auth` before this middleware. Host account routes must select
the adapter's raw guard, so `masqueradeContext` does not perform effective business admission first.
Retain the host's ordinary authentication, account-access and authorisation checks: the blocker
only prevents operations while a mode is active, and passes unauthenticated requests through.

Include password, email, profile, social linking and unlinking, invitation management, session
management and account deletion routes that your host provides, including their forms and reads.
Public recovery, verification and OAuth routes may also opt in: an unauthenticated proof flow
passes without reading mode, while an authenticated actor with an active mode is blocked.
Do not rename host routes to `accountKit.*`; those names remain reserved for registered managed
routes.

An active mode returns the same `403` JSON error as the managed blocker:

```json
{
  "errors": [
    {
      "code": "E_MASQUERADE_ACTION_BLOCKED",
      "message": "Action is blocked while masquerading",
      "blockedBy": "sensitive"
    }
  ]
}
```

The application still owns message translation. Both view and edit modes are blocked, even when
the raw token lacks the Masquerade ability. No row, an idle or expired row, or an unauthenticated
request passes; an unavailable guard or store fails closed with `503 E_MASQUERADE_UNAVAILABLE`.
The check neither clears nor extends mode and does not call Account Kit `current`.

Apply this middleware only to the account routes you intend to block. Keep native logout, CSRF
bootstrap, Masquerade status/start/stop controls and effective business routes outside its groups;
it has no route-name exemptions of its own. The global blocker's managed logout and CSRF exemptions
continue to apply. Hosts that do not install the named middleware keep their existing behaviour.

## Review the route report

Run `node ace masquerade:routes` after routes are registered. With the provider registered, the
command verifies registration and blocker coverage itself and exits 1 with the reason when that
check fails. Account Kit routes are reported as managed and blocked only when the blocker is
verified. If the blocker is absent or unverified, the routes remain `UNCLASSIFIED` with an
explanatory note. Review that report alongside
the [route coverage guide](route-report.md); host-owned routes using the named blocker are not classified as managed Account Kit routes. The
report does not replace review of host middleware or route behaviour.

## Database and verification boundary

On SQLite, Masquerade's active business admission runs three Account Kit transactions: `current`
validates the actor, then `inspectAccountAccess` inspects the actor and target. Each transaction
takes the database writer lock, so active-mode traffic serialises with Account Kit writes. With
session management enabled, `current` also writes the session's last-seen time. On a route covered
by the host admission gate, `AccountAdmission.require` adds another transaction before
`masqueradeContext`; `isAdmitted` in `canMasquerade` also performs policy reads on active admission.
An idle request that passes through Account Kit's managed authentication runs one adapter `current`
transaction, plus the host gate transaction if that route is in its scope. Retries can re-run
callbacks, including `canAccess`, so keep them safe to retry. PostgreSQL locks the individual
account row. Masquerade supports this integration only on SQLite and PostgreSQL, matching its
existing database support. See the [troubleshooting guide](troubleshooting.md) for common
configuration failures.
