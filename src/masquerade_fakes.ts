import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { checkActiveMode } from './active_mode.ts'
import { authenticateActorIdentity } from './actor_identity.ts'
import { admitOnce } from './request_admission.ts'
import { MasqueradeFakeScope } from './masquerade_fake_scope.ts'
import type { MasqueradeFake } from './masquerade_fake_scope.ts'
import type { MasqueradeRuntime } from './integration/runtime.ts'
import type { MasqueradeService } from './types.ts'

/** Partial service and runtime overrides installed in tests via `fakeMasquerade`. */
export type MasqueradeOverrides = Partial<
  MasqueradeService<HttpContext> & Pick<MasqueradeRuntime, 'admit' | 'activeMode' | 'actor'>
>

type FakeState = { kind: 'inactive' } | { kind: 'installed'; overrides: MasqueradeOverrides }

const runtimeMethods = new Map<PropertyKey, keyof MasqueradeOverrides>([
  [admitOnce, 'admit'],
  [checkActiveMode, 'activeMode'],
  [authenticateActorIdentity, 'actor'],
])

/**
 * Per-application test fake registry. Unoverridden methods remain bound to the real instance
 * so native private fields work, while the runtime's internal symbols map to named overrides.
 * @internal
 */
export class MasqueradeFakes {
  #state: FakeState = { kind: 'inactive' }
  #environment: string

  constructor(environment: string) {
    this.#environment = environment
  }

  wrap<T extends MasqueradeService<HttpContext>>(service: T): T {
    return new Proxy(service, {
      get: (target, key) => {
        if (this.#state.kind === 'installed') {
          const { overrides } = this.#state
          const named = runtimeMethods.get(key) ?? key
          if (Object.hasOwn(overrides, named)) {
            const override = overrides[named as keyof MasqueradeOverrides]
            if (override !== undefined) return override
          }
          const admit = overrides.admit
          if (admit && key === 'resolve')
            return async (ctx: HttpContext) => {
              const admission = await admit(ctx)
              return admission.context
            }
          if (admit && key === 'resolveView')
            return async (ctx: HttpContext) => {
              const admission = await admit(ctx)
              return admission.view
            }
        }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  install(overrides: MasqueradeOverrides): MasqueradeFake {
    if (this.#environment !== 'test')
      throw new RuntimeException('Masquerade test fakes require the test environment')
    if (this.#state.kind === 'installed')
      throw new RuntimeException('Masquerade already has an active test fake for this application')
    this.#state = { kind: 'installed', overrides: { ...overrides } }
    return new MasqueradeFakeScope(() => {
      this.#state = { kind: 'inactive' }
    })
  }
}
