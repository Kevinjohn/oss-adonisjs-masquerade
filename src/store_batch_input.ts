import { E_MASQUERADE_UNAVAILABLE } from './errors.ts'
import { isValidInstant } from './row_validation.ts'

export const MAX_PRUNE_BATCH_SIZE = 1000

/** Enforce the same batch argument contract for production and test stores. */
export function assertBatchLimit(limit: unknown): void {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)
    throw new E_MASQUERADE_UNAVAILABLE()
}

export function assertDatedBatch(limit: unknown, instant: unknown): void {
  assertBatchLimit(limit)
  if (!isValidInstant(instant)) throw new E_MASQUERADE_UNAVAILABLE()
}
