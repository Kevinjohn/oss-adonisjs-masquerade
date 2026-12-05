# Use a support mode

This guide follows one browser session from a raw operator session to a customer-specific business
page and back. It uses the native-session integration: the operator remains authenticated by the
`web` guard while the `web_effective` guard resolves the customer as the effective account. The
customer never signs in, and the operator's permissions are never added to the customer's.

Install and configure the provider, raw and effective guards, host callbacks, session, and Shield first as
described in [Install and configure](setup.md). Keep login, logout, and support controls on the raw
actor guard. Keep customer business routes on the effective guard. See the
[API entry-point map](https://kevinjohn.github.io/oss-adonisjs-masquerade/reference/index#supported-package-imports) for the HTTP entry point,
`MasqueradeController`, `MasqueradeContextMiddleware` (also available as a default export from
`/masquerade_context_middleware`), and the route markers used below.

## Mount the JSON controls

`MasqueradeController` implements JSON status, start, and stop responses. The package controller
does not render Edge or redirect. Its control responses are `no-store` and vary on `Accept` and
`X-Masquerade-Context`. After configuring AdonisJS Limiter, pass `--control-routes` to the
Masquerade configure hook to draft and preload `start/masquerade_routes.ts`. Otherwise define
the limiters and mount the controls yourself with `runtime.registerRoutes`, using raw session
authentication and independent host-owned start and stop limiters. The
native-session example mounts its bearer controls this way and its session controls by hand on a
form controller. Keep Shield's CSRF middleware enabled for cookie-authenticated POST requests.

<!-- host-recipe:control-routes -->

```ts
import { middleware } from '#start/kernel'
import { startMasqueradeLimiter, stopMasqueradeLimiter } from '#start/masquerade_limiter'
import router from '@adonisjs/core/services/router'
import runtime from '@kevinjohn/adonisjs-masquerade/services/main'

runtime.registerRoutes(router, {
  auth: middleware.auth,
  guard: 'web',
  startLimiter: startMasqueradeLimiter,
  stopLimiter: stopMasqueradeLimiter,
})
```

`runtime.registerRoutes` mounts `GET /masquerade`, `POST /masquerade/start` and `POST /masquerade/stop`
on `MasqueradeController`, named `masquerade.status`, `masquerade.start` and `masquerade.stop`. It
applies `auth({ guards: [guard] })` to the group and each limiter to its own route. It throws at
registration when the guard, the auth middleware or either limiter is missing, or when both
limiters are the same middleware. `prefix` and `as` change the path and name prefixes, for example
`prefix: '/api/masquerade', as: 'token.masquerade'` for an access-token guard. It returns the route
group, so the host can add middleware or a domain. Mount the routes by hand only when the controls
need a different shape; [route coverage review](route-report.md) reports both as `CONTROL`.

Define separate budgets keyed by the authenticated raw actor. Configure writes
`start/masquerade_limiter.ts` with `--control-routes`. It allows 10 starts and 10 stops per
operator per minute. Tune both limits to the host's support workflow and infrastructure. The example below reads them from the environment.

<!-- host-recipe:control-limiters -->

```ts
import limiter from '@adonisjs/limiter/services/main'
import env from '#start/env'
import type User from '#models/user'

const duration = '1 minute'

export const startMasqueradeLimiter = limiter.define('masquerade_start', (ctx) => {
  const actor = ctx.auth.use('web').getUserOrFail() as User
  return limiter
    .allowRequests(env.get('MASQUERADE_START_REQUESTS') ?? 10)
    .every(duration)
    .usingKey(String(actor.id))
})

export const stopMasqueradeLimiter = limiter.define('masquerade_stop', (ctx) => {
  const actor = ctx.auth.use('web').getUserOrFail() as User
  return limiter
    .allowRequests(env.get('MASQUERADE_STOP_REQUESTS') ?? 10)
    .every(duration)
    .usingKey(String(actor.id))
})
```

The actor-owned target chooser is a host query over accounts eligible for support. Do not expose
all account IDs and rely on the submitted ID alone: the start callback checks eligibility again. For
example, the checked-in native-session demo filters active seeded customers for operator accounts.
Display a host-owned label (such as a name and email), not an internal identifier as the choice
label.

## Read status and start

The [same-origin JSON client](./clients/json.md) runs this workflow in the native-session example.

Read `GET /masquerade` before rendering a control. With no stored row for this owner, the idle response is:

```json
{
  "isMasquerading": false,
  "contextToken": "0.<owner-digest>"
}
```

Render that context token with the form and Shield's CSRF field. The initial idle token uses a
digest of the authority namespace, actor ID and actor incarnation. Committed transitions change
the token. Controls reject stale mode context. Keep raw actor authentication and Shield CSRF
checks in place.

Submit `POST /masquerade/start` with `targetId`, an optional `reason`, optional numeric
`durationSeconds`, optional `access` (`'view'` or `'edit'`), and the token captured with this form. Send the token as
`X-Masquerade-Context` or `_masqueradeContext`; if both are sent they must agree. For a
cookie-authenticated request, also send the host's Shield CSRF token. A JSON request body can look
like this:

```json
{
  "targetId": 42,
  "reason": "Investigating a reported invoice display issue",
  "durationSeconds": 900,
  "access": "view"
}
```

Omitting `access` selects view. Choose **Can edit** deliberately in the start form and send
`access: 'edit'` when the host's `canEdit` callback permits it. The level stays fixed until stop;
restart to choose another level. See the [access contract](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/docs/maintainers/design/spec-masquerade.md#14-view-only-default-and-per-start-edit-access-accepted-22-october-2026).

The default duration is 900 seconds and the default maximum is 3600 seconds. A host can configure
a shorter duration and maximum. When duration is omitted, the configured default is used;
otherwise it must be an integer from 60 seconds through the configured maximum. A maximum below 900
also needs a `durationSeconds` no greater than it; boot names `durationSeconds` otherwise. In a
form post, a blank duration or access field takes its default. The package does not extend a
deadline on later requests.

A reason is optional by default: an absent or blank reason starts the mode and the audit stores
none, so a start form can be a single button. Set `reason: 'required'` in `config/masquerade.ts`
when every start must be justified; a start without a reason is then rejected. A supplied reason
is trimmed and CRLF line endings are normalised to LF. LF and TAB are the only control characters
permitted inside the normalised reason. It must contain 1–500 Unicode code points and no more than
2,000 UTF-8 bytes. Invalid input is rejected, never truncated. Keep secrets and unnecessary
personal information out of the reason.

A successful start returns an active `ModeView` with a fresh token:

```json
{
  "isMasquerading": true,
  "contextToken": "1.<new-owner-specific-nonce>",
  "targetId": "42",
  "access": "view",
  "startedAt": "2026-10-20T10:15:00.000Z",
  "expiresAt": "2026-10-20T10:30:00.000Z"
}
```

The request accepts a string target ID or a safe integer; the response uses its canonical string
form. Only these fields are returned: the state, token, target ID, access level, start time, and fixed deadline. The
view does not contain the reason, actor or target model, stamps, or raw revision. Treat the token
as a hidden concurrency value, not something to display. A persisted active row is usable only
while `expiresAt` is strictly later than the current time. `status` is read-only: it projects an
expired row as idle without clearing or invalidating stored state, leaving the durable transition to
business admission, stop, or cleanup. See
[Security and operations](security.md#duration-transition-and-recovery-behaviour) for that boundary.

Custom server-side status screens can call `service.resolveView(request)` to use the same snapshot
as business admission. If the request expires or invalidates a mode and commits that transition,
the method returns the idle view and token from that commit. The request remains refused for
business work. If another request wins the transition, handle `E_MASQUERADE_CONTEXT_CHANGED`
by refreshing on a new request. Authentication, request-local policy and store failures still
reject. Use raw `status(request)` when you only need to inspect stored state without changing it.

`runtime.admit(ctx)`, `service.resolve(ctx)` and `service.resolveView(ctx)` perform admission
only: they do not enforce effective-route selection, context tokens or route markers. Business code
reads identity from `ctx.auth` on an effective route after `MasqueradeContextMiddleware` has run;
`service.resolveView(ctx)` is safe for status screens.

## Use the effective customer identity

Attach the route markers from the public HTTP entry point and the effective guard to business
routes. Reads remain available under the effective identity. With edit access, `allowMutation()`
permits an ordinary, non-sensitive mutation through route classification; the customer's normal Bouncer
policy still decides whether the handler may act. `sensitive()` always blocks an active support
mode, even if a route also has `allowMutation()`.

<!-- host-recipe:business-routes -->

```ts
import { allowMutation, sensitive } from '@kevinjohn/adonisjs-masquerade/http'
import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'

router
  .get('/support/customer', [() => import('#controllers/demo_controller'), 'customer'])
  .as('demo.customer')
  .use(middleware.auth({ guards: ['web_effective'] }))

router
  .post('/support/customer/preference', [
    () => import('#controllers/demo_controller'),
    'preference',
  ])
  .as('demo.preference')
  .use(allowMutation())
  .use(middleware.auth({ guards: ['web_effective'] }))

router
  .post('/support/customer/sensitive', [() => import('#controllers/demo_controller'), 'sensitive'])
  .as('demo.sensitive')
  .use(sensitive())
  .use(middleware.auth({ guards: ['web_effective'] }))
```

Configure also registers the markers as the named middleware `masquerade` in `start/kernel.ts`,
so a route can use `.use(middleware.masquerade({ marker: 'sensitive' }))` or
`.use(middleware.masquerade({ marker: 'allowMutation' }))` instead of the functions. Both forms
are recognised by `masquerade:routes`. Register the named middleware as `masquerade` so the
context middleware can read its marker. The named middleware checks that its specific marker
is visible on the matched route and fails the request if it is missing.

The handler authorises the effective customer, never the raw actor. The [complete controller recipe](https://github.com/Kevinjohn/oss-adonisjs-masquerade/blob/main/examples/recipe-host/recipe-assets/demo_controller.ts.txt) includes the `Bouncer<User>` helper and a customer-owned reversible preference mutation. The
customer's normal business ability still applies; edit access and `allowMutation()` are both
required for a non-sensitive mutation. The sensitive route is rejected before its handler runs. Do not
offer a bypass for it during support mode.

### Guard an irreversible edit

The transaction-time edit guard, locking read and transaction-bound account inspection are available from [v0.11.0](setup.md#generate-the-starter-files).

Ordinary edit routes use the request's admitted identity and mode snapshot. To recheck the mode
at write time, call `runtime.service.assertActiveInTransaction(ctx, trx)` after the route
and Bouncer checks and immediately before the write. Pass the same `ctx` that was admitted
in edit mode. Use the same transaction for the check and the business write, on the connection
configured for the Lucid control store. A [custom store](custom-stores.md#contract) must
implement the transaction-bound locking read. A pending or missing admission returns
`409 E_MASQUERADE_CONTEXT_CHANGED`. A completed rejection keeps its original error. Passing an
unrelated, completed, or non-transaction Lucid client raises an `InvalidArgumentsException`.

The illustrative host helper below assumes the store uses the default connection. For a
store constructed with `db.connection('support')`, start the transaction with
`db.connection('support').transaction(...)` and use that transaction for the business write.

```ts
import db from '@adonisjs/lucid/services/db'
import runtime from '@kevinjohn/adonisjs-masquerade/services/main'
import type { HttpContext } from '@adonisjs/core/http'

async function resolveTicket(ctx: HttpContext, authorisedTicketId: string) {
  await db.transaction(async (trx) => {
    await runtime.service.assertActiveInTransaction(ctx, trx)
    await trx.from('tickets').where('id', authorisedTicketId).update({ status: 'resolved' })
  })
}
```

In the existing `sessionAuthority` or standalone `accessTokensAuthority` options, provide
`findByIdInTransaction` to load the same user model as the configured provider on that transaction.
For an access-token adapter sharing an authority through `authority`, supply transaction-bound
inspection on the shared authority. The shared-authority adapter rejects a direct
`findByIdInTransaction` option. For a Lucid model, add the direct option after importing your user model and
`TransactionClientContract` from `@adonisjs/lucid/types/database`.

```ts
findByIdInTransaction: (id, transaction) =>
  User.find(id, { client: transaction as TransactionClientContract }),
```

For a custom authority, implement `inspectAccountInTransaction(id, transaction)`. Any native
`isActive` and `securityStamp` callbacks receive the transaction as a second argument during
the guard. The `canMasquerade`, `canEdit` and `canUseRequest` callbacks receive it as
`input.transaction`. Use the supplied client for reads in these callbacks against the same
database, including on SQLite pools with one connection. The built-in Account Kit authority
lacks transaction-bound inspection. After finding a valid matching active row with revision
capacity, the guard returns `E_MASQUERADE_UNAVAILABLE` when the hook is missing.

A stopped, replaced, expired or no longer eligible mode causes `E_MASQUERADE_CONTEXT_CHANGED`.
A request-local policy refusal returns `E_MASQUERADE_NOT_ALLOWED`. Allow a check failure to
leave the transaction callback so Lucid rolls it back. Refresh after a context change and ask
the operator to submit a fresh action. See the [transaction boundary](security.md#transaction-time-edit-checks)
for ordering and database scope.

## Stop with the refreshed token

Every rendered stop form uses the current `contextToken`, including a stop form shown on a customer
page. Send it to `POST /masquerade/stop` with CSRF. A successful stop returns an idle view and
another fresh token:

```json
{
  "isMasquerading": false,
  "contextToken": "2.<new-owner-specific-nonce>"
}
```

Use this returned token for the next control or business form. Each form/action must retain the
token that was rendered with its original user intent. If another tab changes the mode while a
form is open, refresh status and have the operator deliberately rebuild and submit the action.
Never fetch a fresh token in an interceptor and automatically replay an old request.

## Use the runtime in a service

Import the booted runtime from the package's container service in modules loaded by the running
application:

```ts
import runtime from '@kevinjohn/adonisjs-masquerade/services/main'
import type { HttpContext } from '@adonisjs/core/http'

export class ViewAsService {
  status(ctx: HttpContext) {
    return runtime.service.status(ctx)
  }
}
```

During a request, `ctx.containerResolver.make('masquerade.runtime')` resolves the request's runtime.
Keep native adapter construction and callback registration independent of the runtime itself.

## Next steps

- [Edge forms and host redirects](clients/edge.md): adapt the service to host-rendered forms.
- [Recover from errors](errors.md): error items, status codes and recovery after a lost response.
- [Audit business work and observe transitions](audit.md): business audit fields, observers and
  the masquerade history page.
