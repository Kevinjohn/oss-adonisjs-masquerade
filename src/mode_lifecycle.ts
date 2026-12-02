import { E_MASQUERADE_UNAVAILABLE } from './errors.ts'
import type { ActiveModeRow, Instant } from './types.ts'

export function readModeTimestamp(clock: () => Date = () => new Date()): Instant {
  try {
    const instant = clock().toISOString()
    if (!/^\d{4}-/.test(instant)) throw new E_MASQUERADE_UNAVAILABLE()
    return instant
  } catch {
    throw new E_MASQUERADE_UNAVAILABLE()
  }
}

export function isModeExpired(row: ActiveModeRow, now: Instant): boolean {
  return row.expiresAt <= now
}
