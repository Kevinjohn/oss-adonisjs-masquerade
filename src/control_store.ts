import {
  E_MASQUERADE_INVALID_CONFIGURATION,
  E_MASQUERADE_INVALID_STORE,
  E_MASQUERADE_STORE_UNAVAILABLE,
} from './errors.ts'
import type { MasqueradeSetupErrorField } from './error_types.ts'
import type { ControlStore, RequestControlStore } from './types.ts'

const storeErrorFields: Record<keyof ControlStore, MasqueradeSetupErrorField> = {
  testOnly: 'store.testOnly',
  read: 'store.read',
  readForUpdate: 'store.readForUpdate',
  compareAndSet: 'store.compareAndSet',
  recordControlOutcome: 'store.recordControlOutcome',
  expiredBatch: 'store.expiredBatch',
  activeBatch: 'store.activeBatch',
  pruneEvents: 'store.pruneEvents',
}

/** Opens, or reuses, a control store with the capabilities its caller needs. */
export type ControlStoreOpener = <K extends keyof ControlStore>(
  required: readonly K[]
) => Promise<RequestControlStore & Pick<ControlStore, K>>

/** Check that an opened store has the operations its caller needs. */
export function requireStoreCapabilities<K extends keyof ControlStore>(
  store: RequestControlStore,
  required: readonly K[]
): RequestControlStore & Pick<ControlStore, K> {
  const missing = required.find(
    (name) => typeof (store as Partial<ControlStore>)[name] !== 'function'
  )
  if (missing) throw new E_MASQUERADE_INVALID_STORE(storeErrorFields[missing])
  return store as RequestControlStore & Pick<ControlStore, K>
}

/**
 * Resolve the host store and validate the capabilities needed by its caller. A setup error from the
 * factory is rethrown unchanged; any other factory failure becomes `E_MASQUERADE_STORE_UNAVAILABLE`
 * with the original error as its `cause`.
 */
export async function openControlStore<K extends keyof ControlStore>(
  factory: () => Promise<RequestControlStore>,
  environment: string,
  required: readonly K[]
): Promise<RequestControlStore & Pick<ControlStore, K>> {
  let store: RequestControlStore
  try {
    store = await factory()
  } catch (error) {
    if (
      error instanceof E_MASQUERADE_INVALID_CONFIGURATION ||
      error instanceof E_MASQUERADE_INVALID_STORE
    )
      throw error
    throw new E_MASQUERADE_STORE_UNAVAILABLE({ cause: error })
  }
  if (!store) throw new E_MASQUERADE_INVALID_STORE('store')
  if (store.testOnly && environment !== 'test')
    throw new E_MASQUERADE_INVALID_STORE('store.testOnly')
  return requireStoreCapabilities(store, required)
}
