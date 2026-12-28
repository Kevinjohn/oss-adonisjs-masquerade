import { hasAuthMiddleware, routeGuards } from './route_guards.ts'
import type { RouteGuardSelection } from '../types.ts'

type RouteMetadata = { middleware: { all(): Iterable<unknown> } }

export type RouteGuardConfiguration = {
  defaultGuard: string
  effectiveRawGuards: Readonly<Record<string, string>>
  registeredRawGuards: readonly string[]
  primaryRawGuard?: string
}

type RouteGuardInput = RouteGuardConfiguration & { route: RouteMetadata | undefined }

type InvalidSelection = {
  kind: 'invalid'
  reason: 'empty' | 'unregistered' | 'mixed' | 'distinct_raw_guards' | 'missing_primary'
}

type ClassifiedRouteGuard = {
  guards: readonly string[]
  selection: RouteGuardSelection | InvalidSelection
}

/** Inspect the same selection used by runtime, with a reason when auth metadata is invalid. */
export function classifyRouteGuard({
  route,
  defaultGuard,
  effectiveRawGuards,
  registeredRawGuards,
  primaryRawGuard = effectiveRawGuards[defaultGuard],
}: RouteGuardInput): ClassifiedRouteGuard {
  const guards = routeGuards(route, defaultGuard)
  const invalid = (reason: InvalidSelection['reason']): ClassifiedRouteGuard => ({
    guards,
    selection: { kind: 'invalid', reason },
  })
  if (guards.length === 0) {
    if (hasAuthMiddleware(route)) return invalid('empty')
    if (!primaryRawGuard) return invalid('missing_primary')
    return { guards, selection: { kind: 'none', raw: primaryRawGuard } }
  }
  let selection: RouteGuardSelection | undefined
  for (const guard of guards) {
    const effectiveRaw = Object.hasOwn(effectiveRawGuards, guard)
      ? effectiveRawGuards[guard]
      : undefined
    const kind = effectiveRaw ? 'effective' : 'raw'
    const raw = effectiveRaw ?? guard
    if (!registeredRawGuards.includes(raw)) return invalid('unregistered')
    if (!selection || (selection.kind === kind && 'raw' in selection && selection.raw === raw)) {
      selection = { kind, raw }
      continue
    }
    if (kind === 'effective' && selection.kind === 'effective')
      return invalid('distinct_raw_guards')
    if (kind === 'effective' || selection.kind === 'effective') return invalid('mixed')
    selection = { kind: 'ambiguous' }
  }
  return { guards, selection: selection! }
}
