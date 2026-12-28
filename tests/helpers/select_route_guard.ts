import { E_MASQUERADE_GUARD_WIRING } from '../../src/errors.ts'
import { classifyRouteGuard } from '../../src/integration/route_guard_selection.ts'

/** Resolve a route to one raw guard before authenticating or reading mode state. */
export function selectRouteGuard(input: Parameters<typeof classifyRouteGuard>[0]) {
  const { selection } = classifyRouteGuard(input)
  if (selection.kind === 'invalid') throw new E_MASQUERADE_GUARD_WIRING()
  return selection
}
