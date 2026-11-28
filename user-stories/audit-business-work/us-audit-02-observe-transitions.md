# US-AUDIT-02 — Observe committed transitions

As an application developer, I want to subscribe to support transitions so that operators can receive alerts with bounded identity fields.

**Status:** Current under the stated integration.
**Access:** Application developer
**Entry:** Register listeners using the provider’s AdonisJS event declarations.
**Documentation:** [Alerts](../../docs/guide/alerts.md).
**Source:** [Observer delivery](../../src/observers.ts), [Typed event names](../../providers/masquerade_provider.ts).
**Coverage:** [Commit and observer failures](../../tests/core_failures.spec.ts), [Alert recipe](../../tests/docs_alerts_recipe.spec.ts).

## Acceptance criteria

- Listen for `masquerade:started`, `masquerade:stopped`, `masquerade:expired` and `masquerade:invalidated`. Each committed transition supplies a frozen projection with its ledger event ID and no start reason.
- Denied and no-op controls emit no transition. Unknown commit acknowledgements do not emit a success. Inspect authoritative status before taking further action.
- Emitter and info logger callbacks run independently. Throws, rejected promises and indefinitely pending observers do not change the committed result. Delivery to an external alert destination remains the host’s responsibility.

## User flow

```mermaid
flowchart TD
    A["Subscribe to named transition"] --> B["A transition commits and is acknowledged"]
    B --> C["Host listener receives bounded event and attempts notification"]
    C -->|Delivery succeeds| D["Host notification completes"]
    C -->|Listener fails or stays pending| E["Committed mode remains; host owns delivery recovery"]
```

## Code flow

```mermaid
flowchart TD
    A["compareAndSet transition"] --> Q{"Acknowledged applied with matching event ID?"}
    Q -->|Yes| B["Freeze redacted projection"]
    Q -->|No| R["No success event; return conflict or propagate error"]
    B --> C["observe invokes emitter.emit and logger.info independently without awaiting"]
    C -->|Throw or rejected promise| D["observerErrorHandler; failure reporter rejection becomes bounded diagnostic"]
    C -->|Successful or pending observers| E["Return applied without waiting for notification"]
    D --> E
```

**Code references:** [Transition acknowledgement](../../src/mode_transition.ts#L50), [observer delivery](../../src/observers.ts#L41), [provider event types](../../providers/masquerade_provider.ts).
