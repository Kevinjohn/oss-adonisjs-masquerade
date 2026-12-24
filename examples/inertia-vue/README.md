# Inertia Vue support example

This private AdonisJS 7 application was scaffolded from the official [`adonisjs/starter-kits/inertia-vue`](https://github.com/adonisjs/starter-kits/tree/46d235932e3eb6472a16b740fa0b47b5f69fc6fc/inertia-vue) starter at commit `46d235932e3eb6472a16b740fa0b47b5f69fc6fc`. It uses native session authentication, Lucid SQLite, Inertia with Vue 3, and client rendering with SSR disabled. `pnpm-lock.yaml` records the resolved app dependencies. The package dependency points to a locally packed build of this checkout.

From a clean checkout, use Node.js 24 (24.11.1 or later) and pnpm:

```sh
nvm use
pnpm install
pnpm build
pnpm pack:fixture
cd examples/inertia-vue
pnpm install --no-frozen-lockfile
cp .env.example .env
node ace generate:key
node ace migration:run
node ace demo:seed
pnpm dev
```

Open <http://localhost:3378/login> and sign in as `operator@example.test` with password `demo-operator-2026`. The eligible fictional customers are `customer-one@example.test` and `customer-two@example.test`. All credentials and database records are local demo fixtures. `node ace demo:seed` refreshes those three reserved accounts; `node ace demo:reset` removes them. Stop the server with Ctrl+C.

The package specifier resolves to `../../tmp/native-session-package.tgz`, the same tarball the other examples use; repack and reinstall after changing the package. Masquerade is not published to a package registry; to use a release, install its GitHub release tarball as the [setup guide](../../docs/guide/setup.md#generate-the-starter-files) shows.

The raw `web` guard owns login, logout, support status, and start/stop controls. The `web_effective` guard protects customer reads and mutations. Every unsafe form, including an idle start form, captures its context token when the form is created. Shield's CSRF token is independent. The app refreshes the customer page after transitions, encrypts Inertia history, revalidates restored or visible customer pages and the operator workspace, and never replays an old action with a refreshed token.

Choose **View only** or **Can edit** when starting support mode. View only is selected by default; edit access is available only to an operator whose host policy allows it.

The demo commands use `tmp/db.sqlite3`. Functional and browser tests use the separate `tmp/test.sqlite3`, so running the suites does not alter local demo accounts.

## Files to copy

| File                                                         | Shows                                                                                                             |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `config/masquerade.ts`                                       | Authority, policy and Lucid store (delete the `NODE_ENV === 'test'` fixture branches)                             |
| `config/auth.ts`, `app/services/web_guard.ts`                | Raw and effective guards sharing one user provider                                                                |
| `database/migrations/1761885935169_add_support_fields.ts`    | The account columns the policy and stamp read                                                                     |
| `start/kernel.ts`                                            | Context middleware between `initialize_auth` and `silent_auth`                                                    |
| `start/masquerade_control_limiter.ts`                        | Separate start and stop limits keyed by the operator                                                              |
| `app/controllers/demo_controller.ts`, `start/demo_routes.ts` | Workspace and Inertia start/stop on the raw guard; customer page, mutation and sensitive route on `web_effective` |
| `app/services/support_control_input.ts`                      | Reads start/stop fields and the token captured with the form                                                      |
| `inertia/pages/support/workspace.vue`                        | Customer chooser with start and stop                                                                              |
| `inertia/pages/support/customer.vue`                         | Customer page and an edit form                                                                                    |
| `inertia/components/context_form.vue`                        | Captures the context token when a form is created                                                                 |
| `inertia/pages/support/use_identity_freshness.ts`            | Re-checks identity before showing restored pages                                                                  |
| `inertia/components/support_banner.vue`                      | Banner with the deadline and Stop                                                                                 |
| `inertia/pages/support/recovery.vue`                         | Recovery page after a rejected action                                                                             |

The [Vue client guide](../../docs/guide/clients/vue.md) explains each piece.

Run app checks from this directory with `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test functional`, and `pnpm test:browser`. From the repository root, `pnpm test:inertia-vue -- --no-browser` runs the local package build/pack, installs this fixture dependency, and runs the non-browser checks. The full root command also runs the Chromium suite. Browser coverage exercises Chromium and a 320px viewport; it does not certify screen-reader behaviour, other browser engines, or every assistive-technology combination.

While workspace identity is being revalidated, the previous customer name, email and banner stay
hidden. A failed or mismatched response keeps those details hidden and leaves Stop available while
raw status still reports an active mode. After the fixed deadline a fresh workspace shows Start and
omits Stop. The first Start may report that the context changed while recording expiry. Check
current status before choosing a new action. A stale Stop cannot end a newer selection.
