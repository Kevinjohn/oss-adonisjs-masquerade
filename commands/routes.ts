import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { Router } from '@adonisjs/core/http'
import MasqueradeController from '../src/http/masquerade_controller.ts'
import { resolveMasqueradeConfig } from '../src/define_config.ts'
import { routeMarkers } from '../src/integration/route_metadata.ts'
import { guardRegistration } from '../src/integration/guard_registration.ts'
import { accountKitBlockerStatus } from '../src/integration/account_kit_status.ts'
import { verifyManagedRoutes } from '../src/account_kit/managed_route_verification.ts'
import { checkAccountKitBlockerRegistration } from '../src/integration/account_kit_blocker_registration.ts'
import { classifyAccountKitRoute } from '../src/integration/account_kit_route_classification.ts'
import { NativeAdapter } from '../src/integration/native_adapter.ts'
import { classifyRouteGuard } from '../src/integration/route_guard_selection.ts'
import type { RouteGuardConfiguration } from '../src/integration/route_guard_selection.ts'

/** Print a route coverage report from the router's committed route definitions. */
export default class RoutesCommand extends BaseCommand {
  static commandName = 'masquerade:routes'
  static description = 'Report masquerade route coverage and markers'
  static options = { startApp: true }

  @flags.boolean({ description: 'Fail when route coverage requires review' })
  declare verify: boolean

  @flags.array({ description: 'Accept a reviewed host route by exact domain, methods and pattern' })
  declare allowOutsideEffective?: string[]

  async run(): Promise<void> {
    if (this.allowOutsideEffective?.length && !this.verify) {
      this.logger.error('--allow-outside-effective requires --verify.')
      this.exitCode = 1
      return
    }
    const config = await resolveMasqueradeConfig<object>(this.app)
    const router = await this.app.container.make('router')
    const auth = await this.app.container.make('auth.manager')
    const registeredRawGuards: string[] = []
    const effectiveRawGuards: Record<string, string> = Object.create(null)
    for (const [name, factory] of Object.entries(auth.config.guards)) {
      const raw = guardRegistration.getEffectiveFactoryRawGuard(factory)
      if (raw) effectiveRawGuards[name] = raw
      else if (typeof factory === 'function' && !guardRegistration.isEffectiveFactory(factory))
        registeredRawGuards.push(name)
    }
    router.commit()
    const domains = router.toJSON()
    const accountKitProblem = accountKitBlockerStatus.hasAccountKitProvider(this.app)
      ? await this.#verifyAccountKitRoutes(router)
      : undefined
    // Without a configured authority, the runtime holds the native adapter's.
    let authority = config.authority
    if (!authority) {
      const runtime = await this.app.container.make('masquerade.runtime')
      authority = runtime.config.authority
    }
    const native =
      this.verify && this.app.container.hasBinding(NativeAdapter)
        ? await this.app.container.make(NativeAdapter)
        : undefined
    const rawAdapters =
      native && (native.adapters ?? { [native.guard ?? native.authority.guard]: native })
    const { sections, findings } = await analyzeRouteCoverage(
      domains,
      {
        defaultGuard: String(auth.defaultGuard),
        effectiveRawGuards,
        registeredRawGuards,
        primaryRawGuard: authority.guard,
      },
      accountKitBlockerStatus.hasVerifiedAccountKitBlocker(this.app),
      {
        importController: (specifier) => this.app.import(specifier),
        verification: this.verify
          ? {
              exclusions: this.allowOutsideEffective ?? [],
              rawAdapterGuards: Object.keys(auth.config.guards).filter(
                (guard) => rawAdapters && Object.hasOwn(rawAdapters, guard)
              ),
            }
          : undefined,
      }
    )
    for (const section of sections) this.logger.info(section)
    if (accountKitProblem) findings.unshift(accountKitProblem)
    for (const finding of findings) this.logger.error(finding)
    if (findings.length) this.exitCode = 1
  }

  /** Run the Account Kit provider's route check here, so it blocks no other command. */
  async #verifyAccountKitRoutes(router: Router): Promise<string | undefined> {
    try {
      const failure = await verifyManagedRoutes(this.app, router)
      if (failure)
        return `Account Kit routes failed verification (${failure.reason}): ${failure.error.message}`
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return `Account Kit routes failed verification (unexpected): ${message}`
    }
  }
}

type RouteDomains = Record<
  string,
  Array<{
    handler: unknown
    methods: string[]
    pattern: string
    name?: string
    middleware: { all(): Set<unknown> }
  }>
>
type ControllerImporter = (specifier: string) => unknown

export async function inspectRouteCoverage(
  domains: RouteDomains,
  rawGuard: string,
  effectiveGuardName = 'default guard',
  effectiveGuardNames: readonly string[] = [effectiveGuardName],
  effectiveRawGuards: Readonly<Record<string, string>> = {},
  verifiedAccountKitBlocker = false,
  registeredRawGuards: readonly string[] = [rawGuard, ...Object.values(effectiveRawGuards)]
): Promise<string[]> {
  const { sections } = await analyzeRouteCoverage(
    domains,
    {
      defaultGuard: effectiveGuardName,
      effectiveRawGuards: Object.fromEntries(
        effectiveGuardNames.map((name) => [name, effectiveRawGuards[name] ?? rawGuard])
      ),
      registeredRawGuards,
      primaryRawGuard: rawGuard,
    },
    verifiedAccountKitBlocker
  )
  return sections
}

async function analyzeRouteCoverage(
  domains: RouteDomains,
  guardConfiguration: RouteGuardConfiguration,
  verifiedAccountKitBlocker: boolean,
  {
    importController,
    verification,
  }: {
    importController?: ControllerImporter
    verification?: { exclusions: readonly string[]; rawAdapterGuards: readonly string[] }
  } = {}
): Promise<{ sections: string[]; findings: string[] }> {
  const grouped = new Map<string, string[]>()
  const blockerImports = new Map<Function, Promise<boolean>>()
  const controllerImports = new Map<string | Function, Promise<ControllerResult>>()
  const findings: string[] = []
  const unusedExclusions = new Set(verification?.exclusions)
  for (const [domain, routes] of Object.entries(domains)) {
    for (const route of routes) {
      const methods = route.methods.join(',')
      const routeId = `${domain} ${methods} ${route.pattern}`
      const accountKitRoute = classifyAccountKitRoute(route.name)
      if (accountKitRoute !== 'host') {
        if (verification && !verifiedAccountKitBlocker)
          findings.push(
            `${routeId} — managed-route blocker (AccountKitBlocker) missing or unverified`
          )
        const action = route.methods.some((method) => !['GET', 'HEAD', 'OPTIONS'].includes(method))
          ? 'MUTATION'
          : 'READ'
        const category = verifiedAccountKitBlocker
          ? accountKitRoute === 'exempt'
            ? 'Account Kit managed (exempt)'
            : 'Account Kit managed (blocked while active)'
          : 'UNCLASSIFIED'
        const note = verifiedAccountKitBlocker
          ? ''
          : ' (managed-route blocker AccountKitBlocker missing or unverified)'
        const line = `  ${methods.padEnd(18)} ${route.pattern}${domain === 'root' ? '' : ` [${domain}]`} [${category} ${action}]${note}`
        const group = verifiedAccountKitBlocker ? 'Account Kit managed' : 'unprotected'
        const lines = grouped.get(group)
        if (lines) lines.push(line)
        else grouped.set(group, [line])
        continue
      }
      const blockerRegistered = await checkAccountKitBlockerRegistration(
        route.middleware.all(),
        blockerImports
      )
      const { guards, selection } = classifyRouteGuard({ ...guardConfiguration, route })
      const labels = guards.length ? guards : ['unprotected']
      const hasEffectiveGuard = guards.some((guard) =>
        Object.hasOwn(guardConfiguration.effectiveRawGuards, guard)
      )
      const guardProblem =
        selection.kind === 'invalid' ? guardSelectionProblems[selection.reason] : undefined
      const policy = routeMarkers({ route })
      const packageControl = await classifyPackageControl(
        route.handler,
        controllerImports,
        importController
      )
      const control = packageControl.kind === 'control'
      const isControlInferredFromName = !control && isHostControl(route.name)
      const effectiveGuardedControl = control && hasEffectiveGuard
      const compatibleEffectiveGuards = selection.kind === 'effective'
      const markedBusinessOutsideEffectiveGuard =
        !control && policy !== 'default' && !compatibleEffectiveGuards
      if (verification) {
        if (control) {
          if (selection.kind !== 'raw' || !verification.rawAdapterGuards.includes(selection.raw))
            findings.push(`${routeId} — package control needs one raw guard with a native adapter`)
        } else if (markedBusinessOutsideEffectiveGuard) {
          findings.push(`${routeId} — business marker needs compatible effective auth`)
        } else if (selection.kind === 'invalid') {
          const message = ['mixed', 'distinct_transports'].includes(selection.reason)
            ? 'incompatible effective guards'
            : guardProblem
          findings.push(`${routeId} — ${message}`)
        } else if (!compatibleEffectiveGuards && !unusedExclusions.delete(routeId)) {
          findings.push(`${routeId} — outside effective guard; review route intent`)
        }
      }
      for (const guard of labels) {
        const category =
          selection.kind === 'invalid' ||
          selection.kind === 'none' ||
          selection.kind === 'ambiguous'
            ? 'UNCLASSIFIED'
            : control
              ? 'CONTROL'
              : isControlInferredFromName
                ? 'POSSIBLE CONTROL'
                : selection.kind === 'raw'
                  ? 'RAW-GUARD BUSINESS'
                  : 'BUSINESS'
        const action = route.methods.some((method) => !['GET', 'HEAD', 'OPTIONS'].includes(method))
          ? 'MUTATION'
          : 'READ'
        const notes = [
          policy === 'sensitive' ? 'sensitive' : '',
          blockerRegistered ? 'account blocker AccountKitAccountBlocker registered' : '',
          policy === 'allow_mutation' ? 'allowMutation' : '',
          markedBusinessOutsideEffectiveGuard
            ? 'business marker needs compatible effective auth'
            : '',
          isControlInferredFromName ? 'name-inferred; review handler' : '',
          packageControl.kind === 'unresolved' ? 'unresolved handler' : '',
          effectiveGuardedControl ? 'effective guard; controls must use raw guard' : '',
          guardProblem,
        ]
          .filter(Boolean)
          .join(',')
        const line = `  ${methods.padEnd(18)} ${route.pattern}${domain === 'root' ? '' : ` [${domain}]`} [${category} ${action}]${notes ? ` (${notes})` : ''}`
        const lines = grouped.get(guard)
        if (lines) lines.push(line)
        else grouped.set(guard, [line])
      }
    }
  }
  for (const routeId of unusedExclusions)
    findings.push(`${routeId} — unused --allow-outside-effective entry`)
  const sections = [...grouped]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([guard, lines]) => `${guard}\n${lines.join('\n')}`)
  return { sections, findings }
}

const guardSelectionProblems = {
  empty: 'named auth middleware selects no guards',
  unregistered: 'auth guard is not registered',
  mixed: 'unsupported mixed effective/non-effective guards',
  distinct_transports: 'unsupported distinct effective credential transports',
  missing_primary: 'no primary raw guard configured',
} as const

type ControllerResult = { kind: 'control' } | { kind: 'other' } | { kind: 'unresolved' }

async function classifyPackageControl(
  handler: unknown,
  cache: Map<string | Function, Promise<ControllerResult>>,
  importController?: ControllerImporter
): Promise<ControllerResult> {
  if (!handler || typeof handler !== 'object') return { kind: 'other' }
  const { method, reference, importExpression } = handler as {
    method?: unknown
    reference?: unknown
    importExpression?: unknown
  }
  if (!['status', 'start', 'stop'].includes(String(method))) return { kind: 'other' }
  if (typeof reference === 'string') {
    if (typeof importExpression !== 'string' || !importController) return { kind: 'unresolved' }
    return classifyImportedControl(
      importExpression,
      () => importController(importExpression),
      cache
    )
  }
  if (!Array.isArray(reference)) return { kind: 'other' }
  const lazyController = reference[0]
  if (typeof lazyController !== 'function') return { kind: 'unresolved' }
  // The router records null for a direct constructor and a string for an import factory.
  if (importExpression === null) return classifyController(lazyController)
  if (typeof importExpression !== 'string') return { kind: 'unresolved' }
  return classifyImportedControl(lazyController, () => lazyController(), cache)
}

function classifyImportedControl(
  key: string | Function,
  load: () => unknown,
  cache: Map<string | Function, Promise<ControllerResult>>
): Promise<ControllerResult> {
  let result = cache.get(key)
  if (!result) {
    result = (async () => {
      try {
        const module = await load()
        const controller =
          module && typeof module === 'object' && 'default' in module
            ? (module as { default?: unknown }).default
            : undefined
        return typeof controller === 'function'
          ? classifyController(controller)
          : { kind: 'unresolved' }
      } catch {
        return { kind: 'unresolved' }
      }
    })()
    cache.set(key, result)
  }
  return result
}

function classifyController(candidate: Function): ControllerResult {
  return candidate === MasqueradeController ||
    (candidate.prototype &&
      Object.prototype.isPrototypeOf.call(MasqueradeController.prototype, candidate.prototype))
    ? { kind: 'control' }
    : { kind: 'other' }
}

function isHostControl(name: string | undefined): boolean {
  return new Set([
    'login',
    'signup',
    'register',
    'logout',
    'auth.login',
    'auth.signup',
    'auth.register',
    'auth.logout',
    'session.login',
    'session.logout',
  ]).has(name?.toLowerCase() ?? '')
}
