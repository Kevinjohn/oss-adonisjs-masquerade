import { E_MASQUERADE_INVALID_TRANSITION } from './errors.ts'
import type { ControlOutcomeEvent } from './types.ts'

const outcomeKinds = new Set(['start_denied', 'stop_denied', 'control_noop'])

/** A control outcome is audit only: it never carries a transition kind or changes a mode row. */
export function assertControlOutcome(event: ControlOutcomeEvent): void {
  if (
    !event ||
    !outcomeKinds.has(event.kind) ||
    event.reason !== undefined ||
    (event.access !== undefined && event.access !== 'view' && event.access !== 'edit') ||
    (event.kind === 'control_noop' && event.modeId !== undefined)
  )
    throw new E_MASQUERADE_INVALID_TRANSITION()
}
