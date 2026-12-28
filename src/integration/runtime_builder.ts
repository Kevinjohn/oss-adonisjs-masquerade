import { MasqueradeCallbackRegistration } from '../callback_registration.ts'
import type { MasqueradeFakes } from '../masquerade_fakes.ts'
import { NativeAdapter } from './native_adapter.ts'
import { debugLogger, reportObserverError } from '../debug.ts'
import { E_MASQUERADE_GUARD_WIRING } from '../errors.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type {} from '@adonisjs/auth/auth_provider'
import type { GuardContract } from '@adonisjs/auth/types'
import type { HttpContext, Router } from '@adonisjs/core/http'
import type { ApplicationService } from '@adonisjs/core/types'
import { completeConfig, resolveMasqueradeConfig, validateConfig } from '../define_config.ts'
import type { CompleteMasqueradeConfig } from '../define_config.ts'
import { resolveCallbacks } from '../callback_registration.ts'
import { createMasqueradeService } from '../service.ts'
import { admitOnce } from '../request_admission.ts'
import { checkActiveMode } from '../active_mode.ts'
import { authenticateActorIdentity } from '../actor_identity.ts'
import type { ControlStore, RequestAdmission, RequestControlStore } from '../types.ts'
import type { MasqueradePermissions, NativeAuthority, OwnerKey, PruneOptions } from '../types.ts'
import type { MasqueradeRoutesOptions, NativeRuntimeAdapter } from '../types.ts'
import { isPruneStoreFailure, pruneMasquerade } from '../prune.ts'
import type { PruneDependencies } from '../prune.ts'
import { MasqueradeRuntime } from './runtime.ts'
import { guardRegistration } from './guard_registration.ts'
import type { NativeGuardDriver } from './guard_registration.ts'
import { deriveGuardWiring } from './guard_wiring.ts'
import { routeGuards } from './route_guards.ts'
import { classifyRouteGuard } from './route_guard_selection.ts'
import { mountControlRoutes } from '../http/control_routes.ts'
import { barSourceLoader, hasMasqueradeRawAdapter, resolveBarOptions } from '../http/bar/inject.ts'
import { BarSourceLoader, validateBarSource } from '../http/bar/source_loader.ts'
import type { ResolvedBarSource } from '../http/bar/source_loader.ts'
import { controlStoreFailed, openedControlStore } from '../control_store_lifetime.ts'
import type { ControlStoreOpener } from '../control_store.ts'

type TransitionName =
  'masquerade:started' | 'masquerade:stopped' | 'masquerade:expired' | 'masquerade:invalidated'
export interface RuntimeConfiguration {
  config: CompleteMasqueradeConfig<unknown, HttpContext>
  native: NativeRuntimeAdapter
  effectiveGuardName: string
  effectiveGuardNames: readonly string[]
  effectiveRawGuards: Readonly<Record<string, string>>
  effectiveDrivers: Readonly<Record<string, NativeGuardDriver>>
  registeredRawGuardNames: readonly string[]
  rawAdapters: Readonly<Record<string, NativeRuntimeAdapter>>
  barSource?: ResolvedBarSource
}
/** Validate native wiring without constructing the store or authenticating a request. */
export async function resolveRuntimeConfiguration(
  app: ApplicationService
): Promise<RuntimeConfiguration> {
  const configured = await resolveMasqueradeConfig<HttpContext>(app)
  const registry = await app.container.make(MasqueradeCallbackRegistration)
  const callbacks = await registry[resolveCallbacks]()
  const native = await app.container.make(NativeAdapter)
  if (callbacks?.native && callbacks.native !== native)
    throw new InvalidArgumentsException(
      'Masquerade native is supplied by both NativeAdapter and MasqueradeCallbackRegistration'
    )
  if (callbacks?.permissions && configured.permissions)
    throw new InvalidArgumentsException(
      'Masquerade permissions are supplied by both config/masquerade.ts and MasqueradeCallbackRegistration'
    )
  const config = completeConfig(
    validateConfig({
      ...configured,
      authority: configured.authority ?? (native?.authority as NativeAuthority<unknown>),
      permissions:
        configured.permissions ??
        (callbacks?.permissions as MasqueradePermissions<unknown, HttpContext>),
    })
  )
  if (
    !native ||
    typeof native.authenticateActor !== 'function' ||
    native.authority?.namespace !== config.authority.namespace ||
    native.authority.guard !== config.authority.guard
  )
    throw new InvalidArgumentsException(
      'Native masquerade binding must match configured namespace and guard'
    )
  const auth = await app.container.make('auth.manager')
  const derived = deriveGuardWiring(auth.config.guards, native)
  const primaryRaw = derived.primaryRawGuard
  if (!primaryRaw || primaryRaw !== config.authority.guard)
    throw new InvalidArgumentsException(
      'Native masquerade binding must match configured namespace and guard'
    )
  const rawAdapters = derived.rawAdapters
  if (!rawAdapters || !Object.hasOwn(rawAdapters, primaryRaw))
    throw new InvalidArgumentsException(
      'Native masquerade adapter map must include the primary guard'
    )
  for (const [guard, adapter] of Object.entries(rawAdapters)) {
    if (
      !guard ||
      !adapter ||
      adapter.authority !== native.authority ||
      (adapter.guard ?? adapter.authority.guard) !== guard ||
      typeof adapter.authenticateActor !== 'function'
    )
      throw new InvalidArgumentsException('Native masquerade adapter map is invalid')
    if (
      !Object.hasOwn(auth.config.guards, guard) ||
      typeof (auth.config.guards as Record<string, unknown>)[guard] !== 'function'
    )
      throw new InvalidArgumentsException(
        guard === primaryRaw
          ? 'The configured raw guard must be registered'
          : `The configured raw guard ${guard} must be registered`
      )
  }
  const effectiveGuardName = String(auth.defaultGuard)
  if (!guardRegistration.isEffectiveFactory(auth.config.guards[auth.defaultGuard]))
    throw new InvalidArgumentsException(
      'The default auth guard must be an effective masquerade guard'
    )
  const effectiveDrivers: Record<string, NativeGuardDriver> = Object.create(null)
  for (const [name, factory] of Object.entries(auth.config.guards)) {
    if (!guardRegistration.isEffectiveFactory(factory)) continue
    const raw = derived.effectiveRawGuards[name]
    if (!raw || !Object.hasOwn(rawAdapters, raw))
      throw new InvalidArgumentsException(
        `Effective masquerade guard ${name} has no registered raw adapter`
      )
    // A raw config Auth registered under another name would make this facade authenticate
    // through `raw` while it claims to wrap that other guard.
    const registeredAs = guardRegistration.getEffectiveFactoryRawConfigNames(factory)
    if (registeredAs.length > 0 && !registeredAs.includes(raw))
      throw new InvalidArgumentsException(
        `Effective masquerade guard ${name} wraps the raw guard registered as ${registeredAs.join(', ')}, but authenticates through raw guard ${raw}`
      )
    const effectiveDriver = guardRegistration.getEffectiveGuardDriver(factory)
    if (!effectiveDriver)
      throw new InvalidArgumentsException(
        `Effective masquerade guard ${name} has no native transport metadata`
      )
    // Boot checks declared metadata. Every effective request checks both concrete driver names,
    // including adapters without declarations and those whose declaration agrees at boot.
    const rawDriver = rawAdapters[raw].driverName
    if (rawDriver !== undefined && rawDriver !== effectiveDriver)
      throw new InvalidArgumentsException(
        `Effective masquerade guard ${name} wraps the ${effectiveDriver} driver, but the adapter registered for raw guard ${raw} declares the ${rawDriver} driver`
      )
    effectiveDrivers[name] = effectiveDriver
  }
  const effectiveGuardNames = Object.freeze(
    Object.entries(auth.config.guards)
      .filter(([, factory]) => guardRegistration.isEffectiveFactory(factory))
      .map(([name]) => name)
  )
  const barOptions = resolveBarOptions(config.bar)
  const barSource =
    barOptions.enabled && barOptions.source !== undefined
      ? await validateBarSource(barOptions.source, app.makePath())
      : undefined
  return {
    config,
    native,
    effectiveGuardName,
    effectiveGuardNames,
    effectiveRawGuards: derived.effectiveRawGuards,
    effectiveDrivers: Object.freeze(effectiveDrivers),
    registeredRawGuardNames: derived.registeredRawGuards,
    rawAdapters,
    ...(barSource ? { barSource } : {}),
  }
}
export async function createRuntime(
  app: ApplicationService,
  wiring: RuntimeConfiguration,
  fakes?: MasqueradeFakes
): Promise<MasqueradeRuntime> {
  const emitter = await app.container.make('emitter')
  // A request selects its guard up to three times; log an invalid selection on the first only.
  const loggedInvalidSelection = new WeakSet<HttpContext>()
  const selectGuard = (ctx: HttpContext) => {
    const { guards, selection } = classifyRouteGuard({
      route: ctx.route,
      defaultGuard: wiring.effectiveGuardName,
      effectiveRawGuards: wiring.effectiveRawGuards,
      registeredRawGuards: wiring.registeredRawGuardNames,
      primaryRawGuard: wiring.native.guard ?? wiring.native.authority.guard,
    })
    if (selection.kind !== 'invalid') return selection
    if (!loggedInvalidSelection.has(ctx)) {
      loggedInvalidSelection.add(ctx)
      // A throwing host logger must not replace the unavailable response.
      try {
        ctx.logger?.error(
          {
            code: 'E_MASQUERADE_UNAVAILABLE',
            component: 'guard_wiring',
            reason: selection.reason,
            guards,
          },
          'Masquerade cannot select one actor guard for the route'
        )
      } catch {}
    }
    throw new E_MASQUERADE_GUARD_WIRING()
  }
  const dependencies: PruneDependencies = {
    environment: app.nodeEnvironment,
    emitter: { emit: (name, event) => emitter.emit(name as TransitionName, event) },
    logger: wiring.config.logger ?? debugLogger,
    // Native emitter.emit dispatches listener rejection to its registered onError handler.
    // A failed logger, missing handler or throwing handler reaches this safe diagnostic fallback.
    observerErrorHandler: reportObserverError,
  }
  const service = await createMasqueradeService(wiring.config, {
    ...dependencies,
    authenticateActor: (ctx) => {
      const selected = selectGuard(ctx)
      const adapter =
        selected.kind !== 'ambiguous' && Object.hasOwn(wiring.rawAdapters, selected.raw)
          ? wiring.rawAdapters[selected.raw]
          : undefined
      if (!adapter) throw new E_MASQUERADE_GUARD_WIRING()
      if (selected.kind === 'effective') {
        // The middleware can admit a request before named Auth runs. Construct the selected
        // facades with the real request now, and verify the actual raw guard before any store read.
        for (const name of routeGuards(ctx.route, wiring.effectiveGuardName)) {
          const driver = wiring.effectiveDrivers[name]
          if (!driver) throw new E_MASQUERADE_GUARD_WIRING()
          const rawGuard = wiring.effectiveRawGuards[name]
          for (const guard of [name, rawGuard]) {
            const fields = {
              code: 'E_MASQUERADE_UNAVAILABLE',
              component: 'guard_wiring',
              effectiveGuard: name,
              rawGuard,
              guard,
            }
            let actualDriver: unknown
            try {
              actualDriver = (ctx.auth.use(guard as never) as GuardContract<unknown>).driverName
            } catch (error) {
              ctx.logger?.error(
                { ...fields, error: error instanceof Error ? error.message : String(error) },
                'Masquerade could not construct a guard for the effective route'
              )
              throw new E_MASQUERADE_GUARD_WIRING()
            }
            if (actualDriver !== driver) {
              ctx.logger?.error(
                { ...fields, expectedDriver: driver, actualDriver },
                'Masquerade effective guard and its raw guard use different drivers'
              )
              throw new E_MASQUERADE_GUARD_WIRING()
            }
          }
        }
      }
      return adapter.authenticateActor(ctx)
    },
  })
  const wrapped = fakes ? fakes.wrap(service as InternalService) : (service as InternalService)
  const loader = wiring.barSource
    ? new BarSourceLoader(wiring.barSource, { cache: app.nodeEnvironment === 'production' })
    : undefined
  return Object.freeze(
    new BootedMasqueradeRuntime(wrapped, wiring, selectGuard, dependencies, loader)
  )
}

type InternalService = MasqueradeRuntime['service'] & {
  [admitOnce](ctx: HttpContext): Promise<RequestAdmission<unknown>>
  [checkActiveMode](owner: OwnerKey): Promise<boolean>
  [authenticateActorIdentity](ctx: HttpContext): Promise<{ id: string; incarnation: string }>
  [openedControlStore]: ControlStoreOpener
  [controlStoreFailed](store: RequestControlStore): void
}

class BootedMasqueradeRuntime extends MasqueradeRuntime {
  #internal: InternalService
  #selectGuard: MasqueradeRuntime['selectGuard']
  #rawAdapters: RuntimeConfiguration['rawAdapters']
  #pruneDependencies: PruneDependencies

  declare readonly service: MasqueradeRuntime['service']
  declare readonly config: RuntimeConfiguration['config']
  declare readonly effectiveGuardName: string
  declare readonly effectiveGuardNames: readonly string[]
  readonly [barSourceLoader]?: BarSourceLoader

  constructor(
    service: InternalService,
    wiring: RuntimeConfiguration,
    selectGuard: MasqueradeRuntime['selectGuard'],
    pruneDependencies: PruneDependencies,
    loader?: BarSourceLoader
  ) {
    super()
    this.service = service
    this.config = wiring.config
    this.effectiveGuardName = wiring.effectiveGuardName
    this.effectiveGuardNames = wiring.effectiveGuardNames
    this.#rawAdapters = wiring.rawAdapters
    this.#internal = service
    this.#selectGuard = selectGuard
    this.#pruneDependencies = pruneDependencies
    if (loader) this[barSourceLoader] = loader
  }

  selectGuard(ctx: HttpContext) {
    return this.#selectGuard(ctx)
  }

  admit(ctx: HttpContext) {
    return this.#internal[admitOnce](ctx)
  }

  activeMode(owner: OwnerKey) {
    return this.#internal[checkActiveMode](owner)
  }

  actor(ctx: HttpContext) {
    return this.#internal[authenticateActorIdentity](ctx)
  }

  async prune(options?: PruneOptions) {
    let opened: RequestControlStore | undefined
    // One store serves the whole pass; a failure is recorded for whatever comes next.
    const openStore: ControlStoreOpener = async (required) => {
      const store = await this[openedControlStore](required)
      opened = store
      return store
    }
    try {
      return await pruneMasquerade(this.config, { ...this.#pruneDependencies, openStore }, options)
    } catch (error) {
      if (opened && isPruneStoreFailure(error)) this.#internal[controlStoreFailed](opened)
      throw error
    }
  }

  [hasMasqueradeRawAdapter](guard: string): boolean {
    return Object.hasOwn(this.#rawAdapters, guard)
  }

  [openedControlStore]<K extends keyof ControlStore>(required: readonly K[]) {
    return this.#internal[openedControlStore](required)
  }

  registerRoutes<Guard extends string>(router: Router, options: MasqueradeRoutesOptions<Guard>) {
    return mountControlRoutes(router, options, (guard) => {
      if (this.effectiveGuardNames.includes(guard))
        throw new InvalidArgumentsException(
          `registerRoutes guard ${guard} is an effective guard; use the raw guard it wraps`
        )
      if (!Object.hasOwn(this.#rawAdapters, guard))
        throw new InvalidArgumentsException(`registerRoutes guard ${guard} has no native adapter`)
    })
  }
}

/**
 * Lend the runtime's opened control store to an operator command, so a `startApp` command opens
 * the store once per process. Returns undefined when the application bound no runtime, or a
 * runtime this package did not build; the command then opens the store from its config.
 */
export async function runtimeStoreOpener(
  app: ApplicationService
): Promise<ControlStoreOpener | undefined> {
  if (!app.container.hasBinding('masquerade.runtime')) return undefined
  const runtime = await app.container.make('masquerade.runtime')
  if (!(runtime instanceof BootedMasqueradeRuntime)) return undefined
  return (required) => runtime[openedControlStore](required)
}
