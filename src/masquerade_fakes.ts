import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { MasqueradeFakeScope } from './masquerade_fake_scope.ts'
import type { MasqueradeFake } from './masquerade_fake_scope.ts'
import type { MasqueradeService } from './types.ts'

/**
 * Partial method overrides for {@link MasqueradeService} installed in tests via `fakeMasquerade`.
 */
export type MasqueradeOverrides = Partial<MasqueradeService<HttpContext>>

/**
 * Per-application test fake registry bound as a singleton by `MasqueradeProvider`.
 *
 * Wraps the resolved `MasqueradeService` in a `Proxy` so overrides installed by `fakeMasquerade`
 * reach every caller — including the `services/main` default export, container resolutions,
 * controllers and middleware — while unoverridden methods remain bound to the real service
 * instance so `#private` fields continue to work.
 *
 * @internal
 */
export class MasqueradeFakes {
  #overrides?: MasqueradeOverrides

  wrap<T extends MasqueradeService<HttpContext>>(service: T): T {
    return new Proxy(service, {
      get: (target, key) => {
        if (
          this.#overrides &&
          typeof key === 'string' &&
          Object.hasOwn(this.#overrides, key) &&
          this.#overrides[key as keyof MasqueradeOverrides] !== undefined
        ) {
          return this.#overrides[key as keyof MasqueradeOverrides]
        }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  install(overrides: MasqueradeOverrides): MasqueradeFake {
    if (this.#overrides) {
      throw new RuntimeException('Masquerade already has an active test fake for this application')
    }
    this.#overrides = { ...overrides }
    return new MasqueradeFakeScope(() => {
      this.#overrides = undefined
    })
  }
}
