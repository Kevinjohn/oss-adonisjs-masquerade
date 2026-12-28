import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { E_MASQUERADE_INVALID_TRANSITION } from './errors.ts'
import { openControlStore } from './control_store.ts'
import type { ControlStore, RequestControlStore } from './types.ts'

/** Internal service method that lends the service's opened store to operator work. */
export const openedControlStore = Symbol('openedControlStore')
/** Internal service method that records a failure of the store lent to operator work. */
export const controlStoreFailed = Symbol('controlStoreFailed')

/** Whether a store refused an invalid transition or argument, which says nothing about its health. */
export function isStoreRefusal(error: unknown): boolean {
  return (
    error instanceof E_MASQUERADE_INVALID_TRANSITION || error instanceof InvalidArgumentsException
  )
}

/** The shortest interval between two reopen attempts. */
export const STORE_REOPEN_INTERVAL_MS = 1000

/**
 * Hold one service's opened control store and reopen it through the host factory after an
 * operation on it fails. A retired Lucid adapter, or one whose connection the host closed, stays
 * unusable, so the next operation builds a fresh store instead of failing until a restart. One
 * reopen runs at a time and at most one starts per interval. The failed operation is never
 * retried, so a write whose outcome is uncertain is not repeated.
 */
export class ControlStoreLifetime<K extends keyof ControlStore> {
  readonly #factory: () => Promise<RequestControlStore>
  readonly #environment: string
  readonly #required: readonly K[]
  readonly #now: () => number
  #store: RequestControlStore & Pick<ControlStore, K>
  #failed = false
  #reopening?: Promise<RequestControlStore & Pick<ControlStore, K>>
  #lastReopen = Number.NEGATIVE_INFINITY

  private constructor(
    factory: () => Promise<RequestControlStore>,
    environment: string,
    required: readonly K[],
    store: RequestControlStore & Pick<ControlStore, K>,
    now: () => number
  ) {
    this.#factory = factory
    this.#environment = environment
    this.#required = required
    this.#store = store
    this.#now = now
  }

  /** Open the first store; its errors are those of `openControlStore`. */
  static async open<K extends keyof ControlStore>(
    factory: () => Promise<RequestControlStore>,
    environment: string,
    required: readonly K[],
    now: () => number = () => performance.now()
  ): Promise<ControlStoreLifetime<K>> {
    const store = await openControlStore(factory, environment, required)
    return new ControlStoreLifetime(factory, environment, required, store, now)
  }

  /** The store for the next operation, reopened first when an operation on it failed. */
  current(): Promise<RequestControlStore & Pick<ControlStore, K>> {
    if (!this.#failed) return Promise.resolve(this.#store)
    if (this.#reopening) return this.#reopening
    const now = this.#now()
    if (now - this.#lastReopen < STORE_REOPEN_INTERVAL_MS) return Promise.resolve(this.#store)
    this.#lastReopen = now
    this.#reopening = openControlStore(this.#factory, this.#environment, this.#required)
      .then((store) => {
        this.#store = store
        this.#failed = false
        return store
      })
      .finally(() => {
        this.#reopening = undefined
      })
    return this.#reopening
  }

  /**
   * Run one store operation. A rejection marks that store failed, unless the store refused its
   * input; see `isStoreRefusal`.
   */
  async run<T>(
    operation: (store: RequestControlStore & Pick<ControlStore, K>) => Promise<T>
  ): Promise<T> {
    const store = await this.current()
    try {
      return await operation(store)
    } catch (error) {
      if (!isStoreRefusal(error)) this.markFailed(store)
      throw error
    }
  }

  /** Record that `store` failed, so the next operation reopens it. A replaced store is ignored. */
  markFailed(store: RequestControlStore): void {
    if (store === this.#store) this.#failed = true
  }
}
