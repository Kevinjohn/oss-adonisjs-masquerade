import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { E_MASQUERADE_INVALID_TRANSITION } from './errors.ts'
import { openControlStore, requireStoreCapabilities } from './control_store.ts'
import type { ControlStore, RequestControlStore } from './types.ts'

/** Internal service method that lends the service's opened store to operator work. */
export const openedControlStore = Symbol('openedControlStore')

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
   * Run one store operation. A rejection marks that store failed, except a refused invalid
   * transition or invalid argument, which is the store validating its input rather than failing.
   */
  async run<T>(
    operation: (store: RequestControlStore & Pick<ControlStore, K>) => Promise<T>
  ): Promise<T> {
    const store = await this.current()
    try {
      return await operation(store)
    } catch (error) {
      const refused =
        error instanceof E_MASQUERADE_INVALID_TRANSITION ||
        error instanceof InvalidArgumentsException
      if (!refused && store === this.#store) this.#failed = true
      throw error
    }
  }

  /**
   * Lend the store to work that runs several operations, such as a prune pass. Each operation goes
   * through `run`, so a failure in that work reopens the store for whatever comes next.
   */
  async lend<Lent extends keyof ControlStore>(
    required: readonly Lent[]
  ): Promise<RequestControlStore & Pick<ControlStore, Lent>> {
    const lent = requireStoreCapabilities(await this.current(), required)
    // The target is empty because a proxy must return a frozen store's own methods unchanged.
    return new Proxy({} as typeof lent, {
      get: (_target, name) => {
        const member: unknown = Reflect.get(lent, name)
        if (typeof member !== 'function') return member
        return (...input: unknown[]) =>
          this.run(async (store) => {
            const operation = Reflect.get(store, name) as unknown as typeof member
            return Reflect.apply(operation, store, input)
          })
      },
    })
  }
}
