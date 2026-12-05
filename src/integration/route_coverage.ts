import MasqueradeController from '../http/masquerade_controller.ts'
import { isSafeMethod } from '../http/context_protocol.ts'
import { routeMarkers } from './route_metadata.ts'
import { checkAccountKitBlockerRegistration } from './account_kit_blocker_registration.ts'
import { classifyAccountKitRoute } from './account_kit_route_classification.ts'
import { classifyRouteGuard } from './route_guard_selection.ts'
import type { RouteGuardConfiguration } from './route_guard_selection.ts'

export type RouteDomains = Record<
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

/** Analyze committed router definitions into grouped coverage sections and verification findings. */
export async function analyzeRouteCoverage(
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
        const action = route.methods.some((method) => !isSafeMethod(method)) ? 'MUTATION' : 'READ'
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
          const message = ['mixed', 'distinct_raw_guards'].includes(selection.reason)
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
        const action = route.methods.some((method) => !isSafeMethod(method)) ? 'MUTATION' : 'READ'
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
  distinct_raw_guards: 'effective guards wrap different raw guards',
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
  const cached = cache.get(key)
  if (cached) return cached
  const result = (async (): Promise<ControllerResult> => {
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
