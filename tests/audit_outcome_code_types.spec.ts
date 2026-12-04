import { test } from '@japa/runner'
import type {
  AuditEvent,
  AuditOutcomeCode,
  MasqueradeErrorCode,
} from '@kevinjohn/adonisjs-masquerade/types'
import type * as root from '../index.ts'

test('AuditOutcomeCode lists the codes Masquerade writes for each event kind', ({
  expectTypeOf,
}) => {
  expectTypeOf<root.AuditOutcomeCode>().toEqualTypeOf<AuditOutcomeCode>()
  expectTypeOf<AuditOutcomeCode<'started'>>().toEqualTypeOf<'started'>()
  expectTypeOf<AuditOutcomeCode<'stopped'>>().toEqualTypeOf<'stopped'>()
  expectTypeOf<AuditOutcomeCode<'expired'>>().toEqualTypeOf<'expired'>()
  expectTypeOf<AuditOutcomeCode<'invalidated'>>().toEqualTypeOf<
    | 'actor_ineligible'
    | 'target_ineligible'
    | 'actor_stamp'
    | 'target_stamp'
    | 'policy_denied'
    | 'edit_denied'
    | 'operator_stopped'
  >()
  expectTypeOf<AuditOutcomeCode<'start_denied'>>().toEqualTypeOf<MasqueradeErrorCode>()
  expectTypeOf<AuditOutcomeCode<'stop_denied'>>().toEqualTypeOf<MasqueradeErrorCode>()
  expectTypeOf<AuditOutcomeCode<'control_noop'>>().toEqualTypeOf<'idle'>()
  // Stored rows and custom writers may hold other strings, so the event field stays open.
  expectTypeOf<string>().toExtend<AuditEvent['outcomeCode']>()
  expectTypeOf<AuditOutcomeCode>().toExtend<AuditEvent['outcomeCode']>()
  const compileCases = () => {
    // @ts-expect-error A started event has a single outcome code.
    const started: AuditOutcomeCode<'started'> = 'stopped'
    // @ts-expect-error Codes outside the vocabulary are not outcome codes.
    const unknown: AuditOutcomeCode = 'operator_stop'
    void [started, unknown]
  }
  expectTypeOf(compileCases).toBeFunction()
})
