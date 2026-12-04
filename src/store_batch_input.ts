import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { isValidInstant } from './row_validation.ts'

export const MAX_PRUNE_BATCH_SIZE = 1000

/** Enforce the same batch argument contract for production and test stores. */
export function assertBatchLimit(limit: unknown): void {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)
    throw new InvalidArgumentsException('Masquerade store batch limit must be a positive integer')
}

export function assertDatedBatch(limit: unknown, instant: unknown): void {
  assertBatchLimit(limit)
  if (!isValidInstant(instant))
    throw new InvalidArgumentsException('Masquerade store batch instant must be a valid instant')
}
