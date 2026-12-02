# US-TESTING-03 — Override Masquerade service methods in a test

As an application test author, I want to install scoped service overrides so that I can control support-mode results for one application test.

**Status:** Current.
**Access:** Application test author in the test environment with the package provider registered on the application under test.
**Entry:** Import `fakeMasquerade` from `@kevinjohn/adonisjs-masquerade/testing` and call `fakeMasquerade(app, overrides)`.
**Documentation:** [Testing guide](../../docs/guide/testing.md#faking-the-masquerade-service).
**Source:** [Testing entry](../../src/testing/fake_masquerade.ts), [provider](../../providers/masquerade_provider.ts), [fake registry](../../src/masquerade_fakes.ts).

## Acceptance criteria

- Supply the application instance and a required `MasqueradeOverrides` object. Its members are individually optional. An omitted or `undefined` method uses the real implementation. Install the fake before making the service calls it should affect. The provider-built runtime still resolves its normal configuration and store.
- The helper refuses a missing provider binding, a non-test environment or a second active fake in the same application. Each application owns its own registry.
- The overrides affect the container-managed service, including the service available from `services/main`. Methods that fall through are bound to the real service. Runtime `admit`, `activeMode` and `actor` calls use their named overrides; an `admit` override also supplies `resolve` and `resolveView` unless those methods have their own overrides.
- The returned `MasqueradeFake` handle restores normal service access when its `using` scope exits or when `restore()` is called. Repeated restoration of the same handle has no effect.

## User flow

```mermaid
flowchart TD
    A["Choose service overrides for the application test"] --> B["Install the scoped fake"]
    B -->|Missing provider or active fake| C["Register the provider or restore the existing fake before retrying"]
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
    B -->|Outside test or fake already active| X
    B -->|Installed| C["Save copied overrides and return the disposable handle"]
    P --> S["Provider supplies the proxy on service resolution"]
    S --> D{"A service member read through masquerade.runtime.service has an applicable override?"}
    D -->|Yes| E["Proxy returns the override"]
    D -->|No; admit override and resolve or resolveView| G["Adapt admission context or view"]
    D -->|Other member| F["Proxy returns real member and binds real methods"]
    C -.-> D
    C --> R["restore or Symbol.dispose clears this application registry"]
```

**Code references:** [Testing entry](../../src/testing/fake_masquerade.ts), [provider](../../providers/masquerade_provider.ts), [registry and proxy](../../src/masquerade_fakes.ts), [disposal](../../src/masquerade_fake_scope.ts).
