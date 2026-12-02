import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { MasqueradeCallbacks } from './types.ts'

type Callbacks = MasqueradeCallbacks<unknown, unknown>
type Factory = () => Callbacks | Promise<Callbacks>

type Registration =
  | { kind: 'unregistered' }
  | { kind: 'registered' | 'failed'; factory: Factory }
  | { kind: 'resolving'; pending: Promise<Callbacks> }
  | { kind: 'resolved'; result: { kind: 'absent' } | { kind: 'registered'; callbacks: Callbacks } }

/** Package-internal reader; not part of the public registry API. */
export const resolveCallbacks = Symbol('masquerade.callbacks.resolve')

/**
 * The `MasqueradeCallbackRegistration` binding: an application provider registers one callback factory.
 * List the application provider before the Masquerade provider in `adonisrc.ts`.
 *
 * @example
 * ```ts
 * import { MasqueradeCallbackRegistration } from '@kevinjohn/adonisjs-masquerade'
 * import type { ApplicationService } from '@adonisjs/core/types'
 *
 * export default class SupportCallbacksProvider {
 *   constructor(protected app: ApplicationService) {}
 *
 *   async boot() {
 *     const registry = await this.app.container.make(MasqueradeCallbackRegistration)
 *     registry.register(async () => {
 *       const { nativeAdapter, masqueradePermissions } =
 *         await import('../app/services/auth/masquerade_authority.js')
 *       return { native: nativeAdapter, permissions: masqueradePermissions }
 *     })
 *   }
 * }
 * ```
 */
export class MasqueradeCallbackRegistration {
  #registration: Registration = { kind: 'unregistered' }
  /**
   * Store the factory; the package invokes it lazily and memoises a successful resolution.
   *
   * @example
   * ```ts
   * registry.register(() => ({
   *   permissions: {
   *     canMasquerade: ({ actor, target }) =>
   *       actor.id === 'support-operator' && target.id === 'customer-42',
   *   },
   * }))
   * ```
   */
  register<User, Request>(
    factory: () => MasqueradeCallbacks<User, Request> | Promise<MasqueradeCallbacks<User, Request>>
  ): void {
    if (this.#registration.kind === 'resolved' && this.#registration.result.kind === 'absent')
      throw new InvalidArgumentsException(
        'Masquerade callbacks must be registered before masquerade.runtime is first resolved'
      )
    if (this.#registration.kind !== 'unregistered')
      throw new InvalidArgumentsException('Masquerade callbacks are already registered')
    if (typeof factory !== 'function')
      throw new InvalidArgumentsException('Masquerade callback factory must be a function')
    this.#registration = { kind: 'registered', factory: factory as Factory }
  }

  /** Share an in-flight resolution and allow a later call to retry a failed factory. */
  [resolveCallbacks](): Promise<MasqueradeCallbacks<unknown, unknown> | undefined> {
    const registration = this.#registration
    switch (registration.kind) {
      case 'unregistered':
        this.#registration = { kind: 'resolved', result: { kind: 'absent' } }
        return Promise.resolve(undefined)
      case 'resolved':
        return Promise.resolve(
          registration.result.kind === 'registered' ? registration.result.callbacks : undefined
        )
      case 'resolving':
        return registration.pending
      case 'registered':
      case 'failed': {
        const { factory } = registration
        const pending = Promise.resolve()
          .then(() => factory())
          .then(
            (callbacks) => {
              this.#registration = { kind: 'resolved', result: { kind: 'registered', callbacks } }
              return callbacks
            },
            (error: unknown) => {
              this.#registration = { kind: 'failed', factory }
              throw error
            }
          )
        this.#registration = { kind: 'resolving', pending }
        return pending
      }
    }
  }
}
