# Masquerade for AdonisJS

[![checks](https://github.com/Kevinjohn/oss-adonisjs-masquerade/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kevinjohn/oss-adonisjs-masquerade/actions/workflows/checks.yml)
[![coverage](https://codecov.io/gh/Kevinjohn/oss-adonisjs-masquerade/branch/main/graph/badge.svg)](https://app.codecov.io/gh/Kevinjohn/oss-adonisjs-masquerade)
[![Node.js 24.11.1+](https://img.shields.io/badge/node-%3E%3D24.11.1-339933)](package.json)
[![AdonisJS 7](https://img.shields.io/badge/AdonisJS-7-5a45ff)](https://adonisjs.com)

> Pre-release (`0.15.4`). Installed from GitHub releases; not published to npm.

Server-side account masquerade (support impersonation) for AdonisJS 7: let an authorised operator
inspect or act as another account for a fixed window while remaining authenticated as themselves.

Support teams inevitably need to see what a customer sees. Logging in as the target user or minting
a target session breaks audit trails and risks accidental writes to billing or security settings.
Masquerade keeps the operator's real session intact, layers an effective guard over customer routes,
defaults to read-only access and hard-blocks sensitive endpoints.

## Why use it

- **Never logs in as the target.** The operator stays authenticated on the raw guard; customer
  routes resolve the effective user without creating a target credential.
- **Read-only by default.** Writes are rejected unless the operator has explicit edit permission
  (`canEdit`) and the route opts in with `allowMutation()`.
- **Sensitive routes stay blocked.** Mark password changes, billing or account deletion with
  `sensitive()` so they are refused even in edit mode. Account Kit's managed account routes can be
  blocked automatically via `AccountKitBlocker`.
- **Policy-driven and time-bounded.** Your `canMasquerade` callback decides who may masquerade as
  whom; sessions expire automatically and can be stopped at any time.
- **Automatic masquerade bar.** Injects a floating single-line bottom dock with a red glow (and an
  **Exit** button when a stop route is discovered or configured) on authenticated HTML pages while a
  mode is active; turn it off with `bar: false` or point `bar.source` at your own HTML/CSS/JS
  folder.
- **Sessions and bearer tokens.** Supports native AdonisJS sessions and opaque access tokens.

## Install

Requires Node.js 24.11.1+, AdonisJS 7, Lucid 22 and (when used with Account Kit) Account Kit `0.19.1`
([0.15.4 release notes](https://github.com/Kevinjohn/oss-adonisjs-masquerade/releases/tag/v0.15.4)):

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-masquerade/releases/download/v0.15.4/kevinjohn-adonisjs-masquerade-0.15.4.tgz
node ace configure @kevinjohn/adonisjs-masquerade --namespace=my_app --guard=web
node ace migration:run
```

`configure` writes the config, native adapter scaffold, shared user provider and Lucid migrations,
and registers the providers and Ace commands in `adonisrc.ts`. Pass `--control-routes` to generate
draft control routes and rate limiters after configuring AdonisJS Limiter. Manually wire the
effective guard and context middleware as shown in the [setup guide](docs/guide/setup.md).

## Quick example

Use the effective guard on customer routes and mark which routes allow mutations or stay blocked:

```ts
import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { allowMutation, sensitive } from '@kevinjohn/adonisjs-masquerade/http'

const OrdersController = () => import('#controllers/orders_controller')
const AccountController = () => import('#controllers/account_controller')

const asCustomer = middleware.auth({ guards: ['web_effective'] })

router.get('/orders', [OrdersController, 'index']).use(asCustomer)
router.post('/orders/:id/notes', [OrdersController, 'note']).use(allowMutation()).use(asCustomer)
router.post('/account/password', [AccountController, 'update']).use(sensitive()).use(asCustomer)
```

Keep control routes (start/stop masquerade) on the raw guard with CSRF protection. Match package
exceptions via `errors` (`import { errors } from '@kevinjohn/adonisjs-masquerade'`); see the
[error guide](docs/guide/errors.md).

### Registering callbacks from a provider

To avoid importing application services from `config/masquerade.ts`, register `native` and
`permissions` from an application provider's `boot()` via `MasqueradeCallbackRegistration` (listed
before `@kevinjohn/adonisjs-masquerade/masquerade_provider` in `adonisrc.ts`). See the
[provider callback guide](docs/guide/setup.md#registering-callbacks-from-a-provider) for the full pattern.

## Companion ecosystem

| Package                                                                                                | Role                                                                                 |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| [Account Kit](https://github.com/Kevinjohn/oss-adonisjs-account-kit)                                   | Core account lifecycle (optional peer `0.19.1`; integrates via `AccountKitBlocker`)  |
| [Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission)                       | Domain allowlists, invitation evidence and approval queues                           |
| [Access Control](https://github.com/Kevinjohn/oss-adonisjs-access-control)                             | Team memberships, ranked roles and Bouncer abilities                                 |
| [Confirm Action with Password](https://github.com/Kevinjohn/oss-adonisjs-confirm-action-with-password) | Step-up password confirmation for sensitive operations                               |
| **Masquerade**                                                                                         | Time-bounded support impersonation (this package)                                    |
| [Audit Log](https://github.com/Kevinjohn/oss-adonisjs-audit-log)                                       | Transactional security and domain audit logging with dual-identity masquerade fields |
| [Starter Examples](https://github.com/Kevinjohn/oss-adonisjs-starter-examples)                         | Four runnable apps demonstrating Masquerade with Account Kit and Access Control      |

## Where to go next

- **Searchable docs**: [kevinjohn.github.io/oss-adonisjs-masquerade](https://kevinjohn.github.io/oss-adonisjs-masquerade/) ([getting started](docs/guide/getting-started.md), [setup](docs/guide/setup.md), [usage](docs/guide/usage.md), [masquerade bar](docs/guide/masquerade-bar.md), [Account Kit integration](docs/guide/account-kit.md), [security model](docs/guide/security.md), [recipes](docs/recipes/index.md), [API reference](docs/reference/README.md)).
- **User stories**: [user-stories/README.md](user-stories/README.md) — source-reviewed start/stop,
  guard resolution, mutation gating and Mermaid diagrams.
- **Coding agents**: [README-AGENTS.md](README-AGENTS.md) — package invariants, contracts and source
  map.
- **Project files**: [DECISIONS.md](DECISIONS.md), [CHANGELOG.md](CHANGELOG.md),
  [CONTRIBUTING.md](.github/CONTRIBUTING.md), [SECURITY.md](.github/SECURITY.md).

## Tested against

CI tests Node.js 24 and AdonisJS 7 (locked, minimum and latest peer versions) against SQLite and
PostgreSQL 16.

## Licence

[MIT](LICENSE.md)
