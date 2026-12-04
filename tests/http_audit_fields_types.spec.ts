import { test } from '@japa/runner'
import type { MasqueradeAuditFields, ModeAccess } from '@kevinjohn/adonisjs-masquerade/types'
import { masqueradeAudit } from '../src/http/audit_fields.ts'

test('audit fields type only the idle and masquerading shapes, with every key', ({
  expectTypeOf,
}) => {
  const identities = {
    actorId: 'a',
    actorIncarnation: 'a',
    effectiveId: 'b',
    effectiveIncarnation: 'b',
  }
  const idle: MasqueradeAuditFields = {
    ...identities,
    isMasquerading: false,
    modeId: null,
    access: null,
  }
  const active: MasqueradeAuditFields = {
    ...identities,
    isMasquerading: true,
    modeId: 'mode',
    access: 'edit',
  }
  void [idle, active]
  expectTypeOf(masqueradeAudit.fields).returns.toEqualTypeOf<Promise<MasqueradeAuditFields>>()
  expectTypeOf<keyof MasqueradeAuditFields>().toEqualTypeOf<
    | 'actorId'
    | 'actorIncarnation'
    | 'effectiveId'
    | 'effectiveIncarnation'
    | 'isMasquerading'
    | 'modeId'
    | 'access'
  >()
  expectTypeOf<
    Extract<MasqueradeAuditFields, { isMasquerading: true }>['access']
  >().toEqualTypeOf<ModeAccess>()
  expectTypeOf<
    Extract<MasqueradeAuditFields, { isMasquerading: false }>['modeId']
  >().toEqualTypeOf<null>()
  const compileCases = () => {
    // @ts-expect-error An idle record carries no mode.
    const idleWithMode: MasqueradeAuditFields = {
      ...identities,
      isMasquerading: false,
      modeId: 'mode',
      access: null,
    }
    // @ts-expect-error A masquerading record always names its mode and access.
    const activeWithoutMode: MasqueradeAuditFields = {
      ...identities,
      isMasquerading: true,
      modeId: null,
      access: null,
    }
    // @ts-expect-error Every key is present, including the null ones.
    const idleWithoutKeys: MasqueradeAuditFields = { ...identities, isMasquerading: false }
    void [idleWithMode, activeWithoutMode, idleWithoutKeys]
  }
  expectTypeOf(compileCases).toBeFunction()
})
