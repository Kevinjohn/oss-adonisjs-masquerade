# US-SETUP-03 — Register integration callbacks during provider boot

As an application developer, I want to register the native adapter and policy from a host provider so that loading Masquerade configuration does not import my application services.

**Status:** Operator.
**Access:** Application developer who controls app config and provider order.
**Entry:** Register one factory on `MasqueradeCallbackRegistration` in a host provider's `boot()`. List that provider before the package's `masquerade_provider`.
**Documentation:** [Registering callbacks from a provider](../../docs/guide/setup.md#registering-callbacks-from-a-provider).
**Source:** [Registry](../../src/callback_registration.ts), [provider](../../providers/masquerade_provider.ts), [runtime construction](../../src/integration/runtime_builder.ts).
**Coverage:** [Callback registry integration](../../tests/callback_registration.spec.ts).

## Acceptance criteria

- `register(factory)` accepts a zero-argument factory which returns an object with optional `native` and `permissions`, either synchronously or through a promise. The registry runs the factory when first needed and shares an in-flight resolution and caches a successful result; a failed factory may be retried on a later resolution. It refuses a second factory and registration after resolution has begun.
- The package uses an existing `NativeAdapter` binding when supplied. Otherwise the package's binding reads `native` from the registry and errors if it is absent. If both supply native adapters, runtime validation accepts the same instance and rejects distinct objects.
- The runtime uses the authority from `config/masquerade.ts` when supplied and otherwise uses the chosen native adapter's authority. An explicit authority must match the adapter's namespace and guard. For policy, provide either config or registered `permissions`; the runtime rejects both and requires one.
- Loading the config validates supplied values and permits omitted authority and policy. Boot with Masquerade config validates completed configuration and guard wiring. Store construction waits for the first runtime resolution, such as in the `app.booted()` callback used by `services/main` or the provider's `ready()` hook. A failed runtime construction can be retried on a later container resolution. Calling standalone `createMasqueradeService` directly requires the completed config with both authority and policy.
- The provider exposes `masquerade.runtime` through the booted container service at `/services/main`. Registration does not authenticate a request. [US-SETUP-02](us-setup-02-select-credential-transport.md) describes live guard checks.

## User flow

```mermaid
flowchart TD
    A["Choose deferred integration values"] --> B["Register factory in an earlier host provider"]
    B --> C["Start application"]
    C --> D{"Runtime resolves?"}
    D -->|Error| E["Correct provider order, conflicting settings or invalid configuration"]
    E --> C
    D -->|Success| F["Configured native transport and policy are ready"]
```

## Code flow

Scope: provider and container resolution up to the configured service.

```mermaid
flowchart TD
    A["MasqueradeProvider.register binds registry and runtime; adds native fallback binding when absent"] --> B["Earlier host boot calls registry.register"]
    B -->|Duplicate or late| X["Throw InvalidArgumentsException"]
    B -->|Accepted| C["MasqueradeProvider.boot with config starts resolveRuntimeConfiguration"]
    C --> D["Read and resolve Masquerade config including its logger, then resolve callback registry"]
    D -->|Validation or factory fails| Y["Boot fails"]
    D -->|Success| E["Resolve NativeAdapter from host binding or registered callbacks"]
    E -->|Missing adapter or binding fails| Y
    E -->|Resolved| G{"Distinct native values or duplicate policy sources?"}
    G -->|Yes| X2["Reject runtime resolution"]
    G -->|No| H["Select config authority or native authority; select configured or registered policy"]
    H --> I["validateConfig and completeConfig; validate native metadata and Auth registration"]
    I -->|Invalid or missing| Y
    I -->|Valid| V["Boot resolves configuration without opening store"]
    V --> K["First resolution of masquerade.runtime constructs the service and store via createRuntime"]
    K -->|Error| W["Runtime resolution fails; a later container make can retry"]
    W -.-> K
    K -->|Success| L["The container service exposes masquerade.runtime"]
```

**Code references:** [Host and fallback bindings](../../providers/masquerade_provider.ts#L13), [factory resolution](../../src/callback_registration.ts#L39), [runtime validation](../../src/integration/runtime_builder.ts#L50), [runtime creation](../../src/integration/runtime_builder.ts#L170), [standalone service](../../src/service.ts#L102).
