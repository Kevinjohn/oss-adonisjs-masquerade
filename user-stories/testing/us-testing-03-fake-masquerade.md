# US-TESTING-03 — Override Masquerade service methods in a test

As an application test author, I want to install scoped service overrides so that I can control support-mode results for one application test.

**Status:** Current.
**Access:** Application test author in the test environment with the package provider registered on the application under test.
**Entry:** Import `fakeMasquerade` from `@kevinjohn/adonisjs-masquerade/testing` and call `fakeMasquerade(app, overrides)`.
**Documentation:** [Testing guide](../../docs/guide/testing.md#faking-the-masquerade-service).
**Source:** [Testing entry](../../src/testing/fake_masquerade.ts), [provider](../../providers/masquerade_provider.ts), [fake registry](../../src/masquerade_fakes.ts).
**Coverage:** [Fake service and lifecycle cases](../../tests/fake_masquerade.spec.ts).

## Acceptance criteria

- Supply the application instance and a required `MasqueradeOverrides` object. Its members are individually optional. An omitted or `undefined` method uses the real implementation. Install the fake before making the service calls it should affect. The provider-built runtime still resolves its normal configuration and store.
- The helper refuses a missing provider binding, a non-test environment, a second active fake in the same application, or explicit `resolve` or `resolveView` overrides supplied without `admit`. Each application owns its own registry.
- The overrides affect the container-managed service, including the service available from `services/main`. Methods that fall through are bound to the real service. Runtime `admit`, `activeMode` and `actor` calls use their named overrides; an `admit` override also supplies `resolve`, `resolveView` and a simulated `assertActiveInTransaction` unless those methods have their own overrides. The simulated transaction check accepts active edit, rejects view as blocked and rejects idle as changed; it runs no locking read or transaction validation.
- The returned `MasqueradeFake` handle restores normal service access when its `using` scope exits or when `restore()` is called. Repeated restoration of the same handle has no effect.

## User flow

```mermaid
flowchart TD
    A["Choose service overrides for the application test"] --> B["Install the scoped fake"]
    B -->|Missing provider, outside test or active fake| C["Use a configured test app and restore any existing fake before retrying"]
    C --> B
    B -->|Installed| D["Exercise the application using the selected overrides"]
    D --> E["Exit the scope or restore the real service explicitly"]
```

## Code flow

```mermaid
flowchart TD
    P["Provider registers fake registry and service bindings"] --> A["fakeMasquerade checks the provider binding"]
    A -->|Missing| X["Throw RuntimeException"]
    A -->|Present| B["Resolve MasqueradeFakes and call install"]
    B -->|Outside test, active fake or resolve override without admit| X
    B -->|Installed| C["Save copied overrides and return the disposable handle"]
    P --> S["Provider supplies the proxy on service resolution"]
    S --> D{"A service member read through masquerade.runtime.service has an applicable override?"}
    D -->|Yes| E["Proxy returns the override"]
    D -->|No; admit override and resolve or resolveView| G["Adapt admission context or view"]
    D -->|No; admit override and transaction check| T["Simulate idle, view or edit result from admission"]
    D -->|Other member| F["Proxy returns real member and binds real methods"]
    C -.-> D
    C --> R["restore or Symbol.dispose clears this application registry"]
```

**Code references:** [Testing entry](../../src/testing/fake_masquerade.ts), [provider](../../providers/masquerade_provider.ts), [registry and proxy](../../src/masquerade_fakes.ts), [disposal](../../src/masquerade_fake_scope.ts).
