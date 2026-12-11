# US-SETUP-01 — Configure policy, authority and request wiring

As an AdonisJS application developer, I want to scaffold and finish Masquerade integration so that control routes and business requests use the host's intended identity and policy boundaries.

**Status:** Operator; current Ace native-session scaffold.
**Access:** Application developer with permission to configure providers, routes, middleware and schema.
**Entry:** `node ace configure @kevinjohn/adonisjs-masquerade`; host config is completed from the emitted steps.
**Documentation:** [Setup guide](../../docs/guide/setup.md), [configuration guide](../../docs/guide/getting-started.md).
**Source:** [configure](../../configure.ts), [config validation](../../src/define_config.ts).
**Coverage:** [Configure tests](../../tests/configure.spec.ts).

## Acceptance criteria

| Input             | Control                                          | Required/default/conditions                                                    |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------------------------ |
| Namespace         | `--namespace` or **Masquerade namespace** prompt | Required; no default. 1–128 ASCII bytes matching `[A-Za-z0-9][A-Za-z0-9_.:-]*` |
| Raw session guard | `--guard` or **Raw session guard name** prompt   | Required; no default. 1–128 ASCII bytes matching `[A-Za-z][A-Za-z0-9_-]*`      |

- Omitted flags prompt for their values. Invalid names stop with an error before scaffolding.
- The command requires configured AdonisJS auth, a resolvable user model, assembler and Lucid. An existing `package.json` that cannot be read or is not JSON stops the command with that error before files are written; if absent, the model directory fallback is used. When no database config is already loaded, configure reads `config/database.ts` and extracts literal migration paths for the selected connection without executing the config. It can resolve `env.get('DB_CONNECTION')` from the process environment or supported dotenv files. When no usable paths are found, configure uses the host migration directory. Read or parse failures stop configure before files are written. Configure resolves the user model from the host import map, falling back to the `adonisrc.ts` models directory. The default Lucid connection’s migration directories take precedence over the `adonisrc.ts` migrations directory. Configure searches those directories for existing modes and events migrations independently before selecting destinations. Multiple matches for either table stop configure before it writes files; an occupied proposed path that Lucid ignores also stops configure. Generated services, providers, controllers, middleware, config, start files and views follow their respective host directories.
- Without `--force`, configure lists and keeps existing scaffolds and generates only missing files. `--force` replaces listed scaffolds and preserves each existing table migration's path and contents. If a codemod skips a requested file, configure exits 1 before registering providers or commands. Review any files already generated before rerunning.
- `--control-routes` requires limiter configuration. Configure refuses a conflicting route profile found in the opposite generated route file or its preload. It checks `start/routes.ts` for hand-mounted controls and refuses a generated control profile over either hand-mounted profile, or the form controller or banner over hand-mounted JSON controls. When a kept config and newly generated routes or limiters use different literal guard names, configure refuses before writing. If it cannot read a literal guard, it warns and uses the supplied guard in the new files.
- The command creates native-session configuration, authority/user provider and, on first setup, separate modes and events migrations using the fixed v1 schema helpers, registers provider and Ace commands, adds the generated routes file to the `adonisrc.ts` preloads with `--control-routes`, appends the status middleware to the router stack with `--banner`, and prints the steps for the host's effective guard, context middleware and control routes.
- Native opaque access-token integration is host-configured separately with an effective token guard and authority, as described in the [access-token guide](../../docs/guide/access-tokens.md). Token authentication is wired by the host.
- Host completes account incarnation, security stamp, active-account and deny-by-default `canMasquerade` callbacks, reviews and applies the migrations, and verifies context enforcement. The generated config starts with `contextEnforcement: 'enforce'`. Covered unsafe business requests need a current token even when no support mode is active. Set `report` temporarily to log freshness failures while existing clients add tokens, then restore enforcement. An ordinary rerun preserves existing config, including a deliberate `report` setting. `--force` replaces it with the scaffold and restores `enforce`. The scaffold calls for a different stamp after privilege, password or suspension changes and whenever all sessions are revoked.
- `defineConfig` normalises and validates supplied values. To defer native adapter or policy wiring until provider boot, follow [US-SETUP-03](us-setup-03-register-integration-callbacks.md). Custom authorities/stores are explicit host integrations; this scaffold does not infer their policy.

Additional configure flags default to off: `--force` refreshes generated destinations while preserving discovered migrations; `--banner` generates and registers status middleware and generates an Edge banner and its form controller; `--form-controller` generates an HTML adapter; `--control-routes` generates and preloads JSON routes, or form routes when combined with `--form-controller`, plus separate limiters. `--control-routes` requires an existing host limiter config before generation. Named route-marker middleware is registered as `masquerade` even without these optional flags.

Configuration inputs, defaults and Lucid persistence choices are shared in [the integration reference](../REFERENCE.md#configuration-and-persistence). An existing database created before 0.12 needs [US-SETUP-04](us-setup-04-upgrade-lucid-tables.md).

## User flow

```mermaid
flowchart TD
    A["Run Ace configure; provide names by flags or prompts"] --> N{"Names valid?"}
    N -->|No| O["See name error and correct input"]
    N -->|Yes| B{"Auth, user model, assembler and Lucid available; package.json (when present) and any needed database config load?"}
    B -->|No| C["See setup error and satisfy prerequisite"]
    B -->|Yes| M{"Migration location valid and unambiguous?"}
    M -->|No| P["Resolve the reported directory problem or competing migrations"]
    M -->|Yes| P2{"Optional profile, limiter and kept guard compatible?"}
    P2 -->|No| E["Resolve the reported conflict and rerun"]
    P2 -->|Yes, ordinary run| K["Keep existing scaffolds and generate missing ones"]
    P2 -->|Yes, forced run| U["Replace selected scaffolds with context enforcement on"]
    K --> S{"Any requested generation skipped?"}
    U --> S
    S -->|Yes| T["See partial-files error; nothing registered; review and rerun with force"]
    S -->|No| F["Review config, provider, migrations and host wiring"]
    F --> G["Implement host policy and apply migrations"]
    G --> V{"Do existing forms and clients send current context tokens?"}
    V -->|Yes| H["Exercise status, start, stop and context-protected routes with enforcement on"]
    V -->|Migration needed| R["Select report explicitly while adding tokens"]
    R --> J["Restore enforcement after token rollout and exercise protected routes"]
```

## Code flow

Scope: Ace native-session scaffolding and provider registration; host-specific policy implementation remains application-owned.

```mermaid
flowchart TD
    A["configure(command)"] --> B["readOption namespace; prompt when omitted"]
    B --> N{"isNamespace valid?"}
    N -->|No| E["Log setup error and set exitCode"]
    N -->|Yes| B2["readOption guard; prompt when omitted"]
    B2 --> N2{"isGuardName valid?"}
    N2 -->|No| E
    N2 -->|Yes| C["Check prerequisites. resolveUserModelPath reads package.json."]
    C -->|"package.json read/parse throws"| R["Error propagates before generation"]
    C --> D{"Prerequisites available?"}
    D -->|No| E
    D -->|Yes| L["resolveMigrationFolders uses loaded config or statically reads config/database.ts; falls back to the host migrations directory when no paths are found"]
    L -->|loadDatabaseConfig throws| R
    L --> M{"resolveMigrationPathsOrReport resolves an unambiguous destination?"}
    M -->|No| E
    M -->|Yes| L2{"Missing limiter or conflicting route profile?"}
    L2 -->|Yes| E
    L2 -->|No| X{"New guard files would conflict with a kept literal guard?"}
    X -->|Yes| E
    X -->|No| F["Keep and list existing files unless forced; warn if the kept guard could not be read; generate requested scaffolds"]
    F --> P["For modes and events separately, preserve discovered migrations"]
    P --> Q["codemods.makeUsingStub only for each missing v1 table migration"]
    Q --> Z{"Any stub skipped?"}
    Z -->|Yes| Y2["Log skipped-paths error, exitCode 1, stop before registration"]
    Z -->|No| G["codemods.updateRcFile registers providers and commands, plus a preload if selected; registerMiddleware adds the route marker and optional banner middleware"]
    G --> V{"Registration failed?"}
    V -->|Yes| W["Log registration error; exitCode 1"]
    V -->|No| H["Print wiring steps, including enforce by default and explicit report for existing clients"]
```

**Code references:** [configure](../../configure.ts), [generated config](../../stubs/config/masquerade.stub), [defineConfig](../../src/define_config.ts), [context middleware](../../src/http/context_middleware.ts), [modes schema](../../src/stores/lucid_modes_table.ts), [events schema](../../src/stores/lucid_events_table.ts), [setup guide](../../docs/guide/setup.md).
