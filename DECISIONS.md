# Decisions

## Departures

1. **Rule departure — VOC-3.** `AuditEvent`, `TransitionEvent`, `ControlOutcomeEvent`, the `masquerade_events` table name, and the `create_masquerade_events.stub` migration name use "event" for persisted audit ledger records rather than AdonisJS `app/events` classes. The names stay as they are.
