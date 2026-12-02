# US-AUDIT-03 — Review a page of transition history

**Scope:** Host recipe and retained example support; neither the package nor the example mounts this history journey.

As an authorised host reviewer, I want to filter the control ledger by time so that I can investigate historical actions without misidentifying a reused account ID.

**Status:** Hidden; the recipe describes a host-provided route and view, which are not mounted in the example.
**Access:** Reviewer authorised by the host
**Entry:** No mounted entry in the package or example. A host may implement the recipe for `GET /admin/masquerade-history`, supply its ability and view, and mount it behind a raw guard.
**Documentation:** [History recipe](../../docs/guide/audit.md).
**Source:** [History controller](../../examples/native-session/app/controllers/masquerade_history_controller.ts), [Date and page parsing](../../examples/native-session/app/services/audit_history_query.ts), [Historical identity](../../examples/native-session/app/services/audit_history_identity.ts).
**Coverage:** [Query validation](../../tests/audit_history_query.spec.ts), [Identity resolution](../../tests/audit_history_identity.spec.ts), [Recipe parity](../../tests/docs_audit_recipe.spec.ts).

## Acceptance criteria

- Authorise viewMasqueradeHistory before parsing or querying. Optional from and to accept ISO dates normalised to UTC. Page defaults to 1 and must be a positive safe integer supplied as canonical decimal text. Invalid filters give HTTP 400.
- Limit results to the configured namespace. Include from, exclude to and order by descending event time then ID. Return up to 50 entries per page.
- Show a current name only when inspection matches both recorded ID and incarnation. Otherwise fall back to the recorded ID. The host must restrict access to historical reasons.

## User flow

Intended host journey. The review route and view are unavailable in the package and example.

Intended host integration; unavailable until the host supplies and mounts the route and view.

```mermaid
flowchart TD
    A["Open authorised history"] --> B["Choose time range and page"]
    B --> Q{"Valid filters?"}
    Q -->|No| R["Receive HTTP 400; correct filters"]
    Q -->|Yes| C["Inspect the recorded accounts"]
```

## Code flow

The controller and query support remain in the example, but there is no mounted route or view. The following path is conditional on host integration.

```mermaid
flowchart TD
    Z["No mounted history route or view in package or example"] -.-> A["Host mounts recipe; authorise viewMasqueradeHistory"] --> Q{"Authorised?"}
    Q -->|No| R["Propagate authorisation refusal"]
    Q -->|Yes| P["Parse query filters"]
    P --> S{"Filters valid?"}
    S -->|No| T["Return HTTP 400"]
    S -->|Yes| B["Query namespace ledger; paginate 50"]
    B --> C["Resolve recorded identities; call host view with matching names or recorded IDs"]
```

**Code references:** [Example controller](../../examples/native-session/app/controllers/masquerade_history_controller.ts#L12), [query filters](../../examples/native-session/app/services/audit_history_query.ts), [identity resolution](../../examples/native-session/app/services/audit_history_identity.ts).
