import { guardRegistration } from './guard_registration.ts'
import type { NativeRuntimeAdapter } from '../types.ts'

export interface DerivedGuardWiring {
  readonly effectiveRawGuards: Readonly<Record<string, string>>
  readonly registeredRawGuards: readonly string[]
  readonly primaryRawGuard: string | undefined
  readonly rawAdapters: Readonly<Record<string, NativeRuntimeAdapter>> | undefined
}

/** Derive effective-to-raw guard mappings, registered raw guards, primary raw guard and raw adapters. */
export function deriveGuardWiring(
  authGuards: Readonly<Record<string, unknown>>,
  native?: NativeRuntimeAdapter
): DerivedGuardWiring {
  const registeredRawGuards: string[] = []
  const effectiveRawGuards: Record<string, string> = Object.create(null)
  for (const [name, factory] of Object.entries(authGuards)) {
    const raw = guardRegistration.getEffectiveFactoryRawGuard(factory)
    if (raw) effectiveRawGuards[name] = raw
    else if (typeof factory === 'function' && !guardRegistration.isEffectiveFactory(factory))
      registeredRawGuards.push(name)
  }
  const primaryRawGuard = native ? (native.guard ?? native.authority?.guard) : undefined
  const rawAdapters = native
    ? (native.adapters ??
      (primaryRawGuard
        ? Object.freeze(
            Object.assign(Object.create(null), { [primaryRawGuard]: native }) as Record<
              string,
              NativeRuntimeAdapter
            >
          )
        : undefined))
    : undefined
  return {
    effectiveRawGuards: Object.freeze(effectiveRawGuards),
    registeredRawGuards: Object.freeze(registeredRawGuards),
    primaryRawGuard,
    rawAdapters,
  }
}
