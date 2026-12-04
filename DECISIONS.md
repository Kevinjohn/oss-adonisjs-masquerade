# Decisions

## Departures

1. **Rule departure — PKG-7.** First-party peers pin the exact version they support. The optional Account Kit peer supports exactly `0.16.0`, recorded in `package.json`, [the integration guide](docs/guide/account-kit.md) and `README-AGENTS.md`. Third-party peers retain caret ranges and their supported floors.
2. **Rule departure — VOC-3.** `AuditEvent`, `TransitionEvent`, `ControlOutcomeEvent`, the `masquerade_events` table name, and the `create_masquerade_events.stub` migration name use "event" for persisted audit ledger records rather than AdonisJS `app/events` classes. The names stay as they are.
3. **Aligning (#564) — PKG-36.** `VerifyAccountKitRoutesMiddleware` (`src/account_kit/verify_routes_middleware.ts`) is server middleware that the Account Kit provider installs itself with `server.use` in its `boot()` hook outside the console. The configure hook does not register it and has no Account Kit step. #564 brings it in line: either the checklist exempts middleware a package's own provider installs, and this entry is removed, or configure gains an Account Kit step that registers it.
