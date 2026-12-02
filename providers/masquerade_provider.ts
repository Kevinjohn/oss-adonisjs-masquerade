import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { createRuntime, resolveRuntimeConfiguration } from '../src/integration/runtime_builder.ts'
import type { RuntimeConfiguration } from '../src/integration/runtime_builder.ts'
import { MasqueradeCallbackRegistration, resolveCallbacks } from '../src/callback_registration.ts'
import { MasqueradeFakes } from '../src/masquerade_fakes.ts'
import type { MasqueradeRuntime } from '../src/integration/runtime.ts'
import type { ObserverEvent } from '../src/types.ts'

/** Validate the complete configured runtime at boot; request auth never reads state on raw routes. */
export default class MasqueradeProvider {
  #wiring?: Promise<RuntimeConfiguration>
  #runtime?: Promise<MasqueradeRuntime>
  constructor(protected app: ApplicationService) {}
  /**
   * Bind the test fake registry, callback registration and runtime. Resolve the native adapter
   * from the registered callbacks when the application has not bound an adapter itself.
   */
  register(): void {
    this.app.container.singleton(
      MasqueradeFakes,
      () => new MasqueradeFakes(this.app.nodeEnvironment)
    )
    this.app.container.singleton(
      MasqueradeCallbackRegistration,
      () => new MasqueradeCallbackRegistration()
    )
    if (!this.app.container.hasBinding(NativeAdapter))
      this.app.container.bind(NativeAdapter, async (resolver) => {
        const registry = await resolver.make(MasqueradeCallbackRegistration)
        const callbacks = await registry[resolveCallbacks]()
        if (!callbacks?.native)
          throw new InvalidArgumentsException(
            'Masquerade needs a native adapter: bind NativeAdapter or register one through MasqueradeCallbackRegistration'
          )
        return callbacks.native
      })
    // Fold caches rejected singletons. Keep the successful runtime shared while allowing a
    // transient callback failure to be retried by a subsequent resolution.
    this.app.container.bind('masquerade.runtime', () => {
      return (this.#runtime ??= this.#createRuntime().catch((error: unknown) => {
        this.#runtime = undefined
        throw error
      }))
    })
  }
  /**
   * Validate configuration and native guard wiring at boot without opening the control store.
   * Store initialisation is deferred until the runtime is first resolved (or `ready()`), so
   * service imports such as `db` from `@adonisjs/lucid/services/db` have resolved via
   * `app.booted()`.
   */
  async boot(): Promise<void> {
    if (this.app.config.get('masquerade') === undefined) return
    await this.#resolveWiring()
  }
  /** Initialise the control store after booted application services are available. */
  async ready(): Promise<void> {
    if (this.app.config.get('masquerade') === undefined) return
    await this.app.container.make('masquerade.runtime')
  }

  async #createRuntime(): Promise<MasqueradeRuntime> {
    const wiring = await this.#resolveWiring()
    const fakes = await this.app.container.make(MasqueradeFakes)
    return createRuntime(this.app, wiring, fakes)
  }

  #resolveWiring(): Promise<RuntimeConfiguration> {
    return (this.#wiring ??= resolveRuntimeConfiguration(this.app).catch((error: unknown) => {
      this.#wiring = undefined
      throw error
    }))
  }
}
export { MasqueradeRuntime } from '../src/integration/runtime.ts'

declare module '@adonisjs/core/types' {
  interface ContainerBindings {
    'masquerade.runtime': MasqueradeRuntime
  }
  interface EventsList {
    'masquerade:started': ObserverEvent
    'masquerade:stopped': ObserverEvent
    'masquerade:expired': ObserverEvent
    'masquerade:invalidated': ObserverEvent
  }
}
