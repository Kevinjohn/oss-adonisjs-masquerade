/** Registration identifies package factories without inspecting private auth state. */
/** Native Auth transport an effective guard wraps, compared with the raw adapter's `driverName`. */
export type NativeGuardDriver = 'session' | 'access_tokens'

type EffectiveFactoryMetadata = { rawGuard?: string; driver?: NativeGuardDriver }

class GuardRegistration {
  #metadata = new WeakMap<object, EffectiveFactoryMetadata>()

  markEffectiveFactory<Factory extends (...args: never[]) => unknown>(
    factory: Factory,
    rawGuard?: string,
    driver?: NativeGuardDriver
  ): Factory {
    this.#metadata.set(factory, { rawGuard, driver })
    return factory
  }
  /**
   * Transport recorded when the effective guard factory was defined, or `undefined` for a factory
   * without that metadata, which boot rejects.
   */
  getEffectiveGuardDriver(factory: unknown): NativeGuardDriver | undefined {
    return typeof factory === 'function' ? this.#metadata.get(factory)?.driver : undefined
  }
  isEffectiveFactory(factory: unknown): boolean {
    return typeof factory === 'function' && this.#metadata.has(factory)
  }
  getEffectiveFactoryRawGuard(factory: unknown): string | undefined {
    return typeof factory === 'function' ? this.#metadata.get(factory)?.rawGuard : undefined
  }
}

export const guardRegistration = new GuardRegistration()
