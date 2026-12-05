# Decisions

## Departures

1. **Rule departure — VOC-3.** `AuditEvent`, `TransitionEvent`, `ControlOutcomeEvent`, the `masquerade_events` table name, and the `create_masquerade_events.stub` migration name use "event" for persisted audit ledger records rather than AdonisJS `app/events` classes. The names stay as they are.
2. **Rule departure — IMP-6.** Package code that is handed the application resolves bindings with `app.container.make()` instead of importing a `services` path: Ace commands use `this.app.container.make()`, as `@adonisjs/core`'s `list:routes` does, and the generated `config/masquerade.ts` resolves its store and logger inside the factories that receive `app`. The provider resolves the configuration in `boot()`, before `app.booted` hooks fill a `services` import, so such an import would still be `undefined` there. Decided in #638.
