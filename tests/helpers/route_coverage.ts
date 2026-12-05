import { analyzeRouteCoverage } from '../../src/integration/route_coverage.ts'
import type { RouteDomains } from '../../src/integration/route_coverage.ts'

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
