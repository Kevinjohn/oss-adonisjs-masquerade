import type { ModeView, RequestAdmission } from './types.ts'

/**
 * Internal integration seam; deliberately absent from the root public API.
 * @internal
 */
export const admitOnce = Symbol('requestAdmission')

export type AdmissionOutcome<User> =
  | { kind: 'admitted'; admission: RequestAdmission<User> }
  | { kind: 'rejected'; cause: unknown; idleView?: ModeView }

export type AdmissionState<User> =
  { kind: 'pending'; promise: Promise<AdmissionOutcome<User>> } | AdmissionOutcome<User>
