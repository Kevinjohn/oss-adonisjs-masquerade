# US-OPS-02 — Review route coverage for Masquerade

As an application maintainer, I want to report and verify route coverage so that I can find control routes, effective-guard business routes, raw-guard routes, markers and unresolved handlers before enabling support access.

**Status:** Operator; Ace report is available when app config and route registration load.
**Access:** Application maintainer with command access.
**Entry:** `node ace masquerade:routes` to report, or add `--verify` to fail a deployment check on coverage findings.
**Documentation:** [Route report](../../docs/guide/route-report.md).
**Source:** [RoutesCommand](../../commands/routes.ts) and [analyzeRouteCoverage](../../src/integration/route_coverage.ts).
**Coverage:** [Routes command tests](../../tests/routes_command.spec.ts), [managed route report and blocker agreement](../../tests/account_kit_provider.spec.ts), [route metadata tests](../../tests/route_metadata.spec.ts).

## Acceptance criteria

- The command requires `config/masquerade`, resolves effective and raw guard names, commits the router, and reports each registered route's methods and pattern. Host-owned routes include guard categories and recognised markers. Managed `accountKit.*` routes instead report their managed or unclassified category and READ/MUTATION label without inspecting guards or route markers.
- Package control handlers use `status`, `start` or `stop` on `MasqueradeController` or a subclass. The Ace command resolves string controller registrations through the application importer; direct and lazy controller registrations are also supported. Unresolved handlers, possible name-inferred controls, unprotected routes, unsupported mixed guards and effective guards wrapping different raw guards remain visible for human review. Supported host-owned account blocker references receive their own label.
- With the Account Kit provider registered, the command runs the provider's registration and blocker check itself in every environment, and a failure prints `Account Kit routes failed verification (<reason>): <message>` and exits 1. Without the provider it runs no Account Kit check.
- The global blocker and report share the `accountKit.*` route-name rule. With verified registration, `accountKit.account.credential.revoke` and `accountKit.auth.csrf` are labelled `Account Kit managed (exempt)` and ordinary managed routes are labelled `Account Kit managed (blocked while active)`. Without verification, every managed route is `UNCLASSIFIED` with a missing or unverified blocker note.
- A business marker (`sensitive()` or `allowMutation()`, including one inherited from a group or supplied through named middleware) is flagged when the route lacks compatible effective auth.
- Both flags are optional. `--verify` defaults to off. With it, findings make Ace exit 1. In addition to marked wiring problems, verification flags unmarked host routes outside effective auth. A positively identified package control must use exactly one raw guard that has a registered native adapter. A possible control inferred from its name follows the host-route rule.
- The repeatable `--allow-outside-effective` flag defaults to an empty list and requires `--verify`. Copy the exact diagnostic key, such as `root GET,HEAD /login`, including the domain (or `root`), ordered comma-separated methods and registered pattern. It accepts a reviewed host route outside effective auth. An unused key, incompatible guard wiring, misplaced business marker, invalid package control or unverified Account Kit route still fails verification.
- The command reads the committed routes for the current environment. Review handler behaviour and middleware order in that environment.

## User flow

```mermaid
flowchart TD
    A["Run node ace masquerade:routes, with verification for a deployment check"] --> B["Review guard groups, markers and unresolved handlers"]
    B --> V{"Verification requested?"}
    V -->|Report only| R["Inspect flagged routes and host wiring"]
    V -->|Yes| C{"Any verification findings?"}
    C -->|No| E["Continue deployment review"]
    C -->|Yes| F["Command exits 1 with exact route keys or unused entries"]
    F --> D{"Is the finding an intentional host route outside effective auth?"}
    D -->|Yes| K["Review its handler and add the exact exclusion"]
    D -->|No| W["Correct the wiring or remove an unused exclusion"]
    K --> A
    W --> A
```

## Code flow

Scope: committed route metadata analysis; report output does not enforce route behaviour.

```mermaid
flowchart TD
    A["RoutesCommand.run"] --> T{"Exclusions supplied without verify?"}
    T -->|Yes| J["Log invalid flags and exit 1"]
    T -->|No| B["Resolve config, router and auth manager; commit router and read toJSON"]
    B --> M{"Account Kit provider registered?"}
    M -->|Yes| A2["Run verifyManagedRoutes and retain any failure"]
    M -->|No| N
    A2 --> N["Derive guard wiring; resolve NativeAdapter for verification if bound; use runtime only if primary raw guard is unresolved"]
    N --> D["analyzeRouteCoverage iterates committed domain, methods and patterns"]
    D --> Q{"classifyAccountKitRoute by route name"}
    Q -->|Managed or exempt| V{"Blocker verified?"}
    V -->|Yes| X["Label blocked while active or exempt"]
    V -->|No| U["Label UNCLASSIFIED; add finding in verification"]
    Q -->|Host| E["Resolve blocker, guards and markers"]
    E --> F["classifyPackageControl resolves controller class, lazy import or string via app.import"]
    F --> K{"Verification enabled?"}
    K -->|No| G["Group and label route lines"]
    K -->|Yes| L{"Control wiring, business markers and guards compatible?"}
    L -->|No| P["Record finding"]
    L -->|Yes, host route outside effective auth| S{"Exact exclusion exists?"}
    S -->|No| P
    S -->|Yes| Y["Consume exclusion for this route"]
    Y --> G
    L -->|Yes, remaining routes| G
    P --> G
    X --> G
    U --> G
    G --> C["Record unused exclusions; log sections and findings including any Account Kit failure"]
    C -->|Findings| Z["Set exitCode to 1"]
    C -->|No findings| OK["Complete successfully"]
```

**Code references:** [RoutesCommand](../../commands/routes.ts), [analyzeRouteCoverage](../../src/integration/route_coverage.ts), [shared route classification](../../src/integration/account_kit_route_classification.ts), [global blocker](../../src/account_kit/managed_blocker_middleware.ts), [shared route verification](../../src/account_kit/managed_route_verification.ts), [route marker resolver](../../src/integration/route_markers.ts).
