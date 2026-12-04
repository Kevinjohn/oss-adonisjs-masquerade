/** Registration identifies package factories without inspecting private auth state. */
/** Native Auth transport an effective guard wraps, compared with the raw adapter's `driverName`. */
export type NativeGuardDriver = 'session' | 'access_tokens'

type RawGuardResolver = (name: string, app: never) => unknown
type RawGuardConfig = { resolver: RawGuardResolver }
type EffectiveFactoryMetadata = {
  rawGuard?: string
  driver?: NativeGuardDriver
  rawConfig?: object
}

class GuardRegistration {
  #metadata = new WeakMap<object, EffectiveFactoryMetadata>()
  #rawResolvers = new WeakMap<object, RawGuardResolver>()
  #rawConfigNames = new WeakMap<object, Set<string>>()

  markEffectiveFactory<Factory extends (...args: never[]) => unknown>(
    factory: Factory,
    rawGuard?: string,
    driver?: NativeGuardDriver,
    rawConfig?: object
  ): Factory {
    this.#metadata.set(factory, { rawGuard, driver, rawConfig })
    return factory
  }
  /**
   * Record every name Auth resolves `raw` under, and return the original resolver so the effective
   * factory's own resolution is not recorded. A frozen config is left untracked.
   */
  trackRawConfig<Config extends RawGuardConfig>(raw: Config): Config['resolver'] {
    const known = this.#rawResolvers.get(raw)
    if (known) return known as Config['resolver']
    const original = raw.resolver.bind(raw) as Config['resolver']
    const names = new Set<string>()
    const tracked: RawGuardResolver = (name, app) => {
      if (typeof name === 'string') names.add(name)
      return original(name, app)
    }
    if (!Reflect.set(raw, 'resolver', tracked)) return original
    this.#rawResolvers.set(raw, original)
    this.#rawConfigNames.set(raw, names)
    return original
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
  /**
   * Names Auth registered the wrapped raw config under. Empty for a config Auth never resolved by
   * name, such as an inline duplicate.
   */
  getEffectiveFactoryRawConfigNames(factory: unknown): readonly string[] {
    const rawConfig =
      typeof factory === 'function' ? this.#metadata.get(factory)?.rawConfig : undefined
    return rawConfig ? [...(this.#rawConfigNames.get(rawConfig) ?? [])] : []
  }
}

export const guardRegistration = new GuardRegistration()
