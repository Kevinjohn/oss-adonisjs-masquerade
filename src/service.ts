import {
  E_MASQUERADE_ACTION_BLOCKED,
  E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED,
  E_MASQUERADE_ALREADY_ACTIVE,
  E_MASQUERADE_AUTHORITY_FAILED,
  E_MASQUERADE_CONTEXT_CHANGED,
  E_MASQUERADE_INVALID_INPUT,
  E_MASQUERADE_INVALID_TRANSITION,
  E_MASQUERADE_NOT_ALLOWED,
  E_MASQUERADE_PERMISSION_FAILED,
  E_MASQUERADE_STORE_UNAVAILABLE,
  E_MASQUERADE_UNAVAILABLE,
  E_MASQUERADE_UNKNOWN_COMMIT,
  MasqueradeRequestException,
} from './errors.ts'
import { errors as authErrors } from '@adonisjs/auth'
import { randomBytes, randomUUID } from 'node:crypto'
import { Exception, InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { completeConfig, validateConfig } from './define_config.ts'
import type { CompleteMasqueradeConfig } from './define_config.ts'
import { buildContextToken } from './context_token.ts'
import { isModeExpired, readModeTimestamp } from './mode_lifecycle.ts'
import { buildAdmittedProjection, buildModeView } from './mode_projection.ts'
import {
  ControlStoreLifetime,
  controlStoreFailed,
  openedControlStore,
} from './control_store_lifetime.ts'
import { requireStoreCapabilities } from './control_store.ts'
import { requireStartSelection } from './start_input.ts'
import { requireControlFields, requireControlToken } from './control_fields.ts'
import { hashSecurityStamp } from './security_stamp.ts'
import { isBoundedString } from './bounded_string.ts'
import { requireValidModeRow } from './row_validation.ts'
import { requireValidSubject } from './subject_validation.ts'
import {
  commitTransition,
  createIdleRowAfterTransition,
  advanceRevision,
  requireClockPastRow,
} from './mode_transition.ts'
import { admitOnce } from './request_admission.ts'
import type { AdmissionOutcome, AdmissionState } from './request_admission.ts'
import { checkActiveMode } from './active_mode.ts'
import { authenticateActorIdentity } from './actor_identity.ts'
import { reportDiagnostic } from './observers.ts'
import type { RequestAdmission } from './types.ts'
import type {
  ActiveModeRow,
  AuditEvent,
  AuditOutcomeCode,
  ControlStore,
  ControlOutcomeKind,
  RequestControlStore,
  EventKind,
  IdleModeRow,
  MasqueradeConfig,
  MasqueradeService,
  ModeRow,
  ModeView,
  OwnerKey,
  ServiceDependencies,
  Subject,
  AccountSnapshot,
  ResolvedContext,
  TransitionEvent,
} from './types.ts'

/**
 * Create the core service shared by the provider, guards, controllers and commands. The config
 * and required dependencies are validated before opening the control store. After a store
 * operation fails, the next operation reopens the store through `config.store`; the failed
 * operation itself is not retried.
 *
 * Injection points on `dependencies`: `authenticateActor` resolves the native actor from the raw
 * guard (SPEC I01); `emitter`, `logger` and `observerErrorHandler` receive committed events and
 * bounded diagnostics (I09, I11); `clock` replaces `new Date()` for expiry (§7.3); `environment`
 * decides whether a test-only store may open.
 *
 * @throws `E_MASQUERADE_INVALID_CONFIGURATION` for an invalid config, or
 *   `E_MASQUERADE_INVALID_STORE` for a store that is missing methods or test-only outside tests.
 *   A store factory that throws either setup error rethrows it unchanged.
 * @throws `E_MASQUERADE_STORE_UNAVAILABLE` (code `E_MASQUERADE_UNAVAILABLE`) when the store
 *   factory throws anything else; the original error is its `cause`.
 * @throws {InvalidArgumentsException} When `authenticateActor` or an observer or diagnostic port is missing.
 *
 * @example
 * ```ts
 * import { createMasqueradeService } from '@kevinjohn/adonisjs-masquerade'
 * import type { MasqueradeConfig, ServiceDependencies } from '@kevinjohn/adonisjs-masquerade/types'
 * import type { HttpContext } from '@adonisjs/core/http'
 *
 * type Account = { id: string; role: string }
 * export async function buildSupportService(
 *   config: MasqueradeConfig<Account, HttpContext>,
 *   dependencies: ServiceDependencies<Account, HttpContext>
 * ) {
 *   return createMasqueradeService(config, dependencies)
 * }
 * ```
 */
export async function createMasqueradeService<User, Request extends object>(
  config: MasqueradeConfig<User, Request, RequestControlStore>,
  dependencies: ServiceDependencies<User, Request>
): Promise<MasqueradeService<Request>> {
  let validated
  try {
    validated = completeConfig(validateConfig(config))
  } catch (error) {
    reportDiagnostic(dependencies, 'configuration', 'validate', 'E_MASQUERADE_UNAVAILABLE')
    throw error
  }
  if (typeof dependencies.authenticateActor !== 'function')
    throw new InvalidArgumentsException('Actor authentication resolver required')
  if (
    typeof dependencies.emitter?.emit !== 'function' ||
    typeof dependencies.logger?.info !== 'function' ||
    typeof dependencies.logger?.error !== 'function' ||
    typeof dependencies.observerErrorHandler !== 'function'
  )
    throw new InvalidArgumentsException('Observer and diagnostic ports required')
  let stores: ServiceStores
  try {
    stores = await ControlStoreLifetime.open(validated.store, dependencies.environment, [
      'read',
      'compareAndSet',
      'recordControlOutcome',
    ])
  } catch (error) {
    reportDiagnostic(dependencies, 'store', 'open', 'E_MASQUERADE_UNAVAILABLE')
    throw error
  }
  return new CoreService(validated, dependencies, stores)
}

type ServiceStores = ControlStoreLifetime<'read' | 'compareAndSet' | 'recordControlOutcome'>
type AuditEventInput<Kind extends EventKind> = {
  owner: OwnerKey
  row: ModeRow | null
  kind: Kind
  outcomeCode: AuditOutcomeCode<Kind>
  reason?: string
}
type TransactionScope<User> = {
  transaction: unknown
  inspectAccount: (id: string) => Promise<AccountSnapshot<User> | null>
}
type AccountInvalidation = 'actor_ineligible' | 'target_ineligible' | 'actor_stamp' | 'target_stamp'
type AdmissionInvalidation = AccountInvalidation | 'expired' | 'policy_denied' | 'edit_denied'
type ActiveAssessment<User> =
  | { kind: 'expired' }
  | { kind: 'invalidated_pending'; code: AccountInvalidation }
  | { kind: 'verified'; actor: Subject<User>; target: Subject<User> }

type AttemptedStart = Pick<AuditEvent, 'targetId' | 'access'>
type ControlReadPhase = { kind: 'reading' } | { kind: 'read'; row: ModeRow | null }
type StartPhase =
  | ControlReadPhase
  | { kind: 'parsed'; row: ModeRow | null; attempted: AttemptedStart }
  | { kind: 'expired'; row: IdleModeRow; attempted: AttemptedStart }
type StopPhase = ControlReadPhase | { kind: 'no_op' }

type ControlOutcomeInput = {
  [Kind in ControlOutcomeKind]: {
    owner: OwnerKey
    row: ModeRow | null
    kind: Kind
    outcomeCode: AuditOutcomeCode<Kind>
    attempted?: AttemptedStart
  }
}[ControlOutcomeKind]

/**
 * Ordered orchestration of the SPEC §6.4 transition table. Admission, transitions, audit emission
 * and account inspection live together because the order of their checks is the contract
 * (AGENTS.md SRP rule 4): `start()` follows §7.1, `admit()` §7.2, `stop()` §7.3, and §14.1 adds
 * the edit checks. Each comment below names the invariant or transition row its check enforces.
 */
class CoreService<User, Request extends object> implements MasqueradeService<Request> {
  #admissionsByRequest = new WeakMap<Request, AdmissionState<User>>()
  #config: CompleteMasqueradeConfig<User, Request, RequestControlStore>
  #dependencies: ServiceDependencies<User, Request>
  #stores: ServiceStores
  constructor(
    config: CompleteMasqueradeConfig<User, Request, RequestControlStore>,
    dependencies: ServiceDependencies<User, Request>,
    stores: ServiceStores
  ) {
    this.#config = config
    this.#dependencies = dependencies
    this.#stores = stores
  }
  #readCurrentTimestamp(): string {
    return readModeTimestamp(this.#dependencies.clock)
  }
  #hashStamp(stamp: unknown): string {
    try {
      return hashSecurityStamp(stamp)
    } catch {
      reportDiagnostic(
        this.#dependencies,
        'authority',
        'security_stamp',
        'E_MASQUERADE_UNAVAILABLE'
      )
      throw new E_MASQUERADE_AUTHORITY_FAILED()
    }
  }
  async #authenticateActor(request: Request): Promise<Subject<User>> {
    let subject: Subject<User>
    try {
      subject = await this.#dependencies.authenticateActor(request)
    } catch (error) {
      // Native authentication errors, request refusals and any other client error (status below
      // 500) keep their rendering and are not diagnostics; an unavailable or unknown failure is
      // reported once.
      if (
        error instanceof authErrors.E_UNAUTHORIZED_ACCESS ||
        (error instanceof Exception && error.status < 500)
      )
        throw error
      this.#reportActorAuthentication()
      if (error instanceof E_MASQUERADE_UNAVAILABLE) throw error
      throw new E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED({ cause: error })
    }
    try {
      return requireValidSubject(subject, this.#config.authority)
    } catch {
      this.#reportActorAuthentication()
      throw new E_MASQUERADE_AUTHORITY_FAILED()
    }
  }
  #reportActorAuthentication(): void {
    reportDiagnostic(
      this.#dependencies,
      'authority',
      'authenticate_actor',
      'E_MASQUERADE_UNAVAILABLE'
    )
  }
  #buildOwnerKey(actor: Subject<User>): OwnerKey {
    return {
      namespace: this.#config.authority.namespace,
      actorId: actor.id,
      actorIncarnation: actor.incarnation,
    }
  }
  async #read(owner: OwnerKey): Promise<ModeRow | null> {
    try {
      return requireValidModeRow(await this.#stores.run((store) => store.read(owner)), owner)
    } catch {
      reportDiagnostic(this.#dependencies, 'store', 'read', 'E_MASQUERADE_UNAVAILABLE')
      throw new E_MASQUERADE_STORE_UNAVAILABLE()
    }
  }
  /** The opened store, reopened after a failure, checked for the operator's capabilities. */
  async [openedControlStore]<K extends keyof ControlStore>(
    required: readonly K[]
  ): Promise<RequestControlStore & Pick<ControlStore, K>> {
    return requireStoreCapabilities(await this.#stores.current(), required)
  }
  /** Reopen `store` before the next operation, when operator work found that it failed. */
  [controlStoreFailed](store: RequestControlStore): void {
    this.#stores.markFailed(store)
  }
  /**
   * Read-only active-mode check: verifies expiry, account eligibility and security stamps without
   * mutating the row or running policy callbacks (used by the Account Kit blocker). Admission
   * applies policy and owns invalidation; every divergence fails closed.
   */
  async [checkActiveMode](owner: OwnerKey): Promise<boolean> {
    if (
      owner.namespace !== this.#config.authority.namespace ||
      typeof owner.actorId !== 'string' ||
      typeof owner.actorIncarnation !== 'string'
    )
      throw new E_MASQUERADE_INVALID_TRANSITION()
    const row = await this.#read(owner)
    if (row?.state !== 'active') return false
    advanceRevision(row)
    const assessment = await this.#assessActiveMode(row, {
      id: owner.actorId,
      incarnation: owner.actorIncarnation,
    })
    return assessment.kind === 'verified' && !isModeExpired(row, this.#readCurrentTimestamp())
  }
  /** The authenticated actor alone: no row read, host callback or invalidation. */
  async [authenticateActorIdentity](
    request: Request
  ): Promise<{ id: string; incarnation: string }> {
    const actor = await this.#authenticateActor(request)
    return { id: actor.id, incarnation: actor.incarnation }
  }
  #createAuditEvent<Kind extends EventKind>({
    owner,
    row,
    kind,
    outcomeCode,
    reason,
  }: AuditEventInput<Kind>): AuditEvent & { kind: Kind } {
    return {
      ...owner,
      id: randomUUID(),
      ...(row?.state === 'active'
        ? {
            modeId: row.modeId,
            targetId: row.targetId,
            targetIncarnation: row.targetIncarnation,
            access: row.access,
          }
        : {}),
      at: this.#readCurrentTimestamp(),
      kind,
      outcomeCode,
      revision: row?.revision ?? 0,
      ...(reason === undefined ? {} : { reason }),
    }
  }
  async #recordControlOutcome({
    owner,
    row,
    kind,
    outcomeCode,
    attempted,
  }: ControlOutcomeInput): Promise<void> {
    try {
      const event = this.#createAuditEvent({ owner, row, kind, outcomeCode })
      if (kind === 'start_denied') {
        delete event.targetId
        delete event.targetIncarnation
        delete event.access
        Object.assign(event, attempted)
      }
      await this.#stores.run((store) => store.recordControlOutcome(event))
    } catch (error) {
      reportDiagnostic(
        this.#dependencies,
        'store',
        'record_control_outcome',
        'E_MASQUERADE_UNAVAILABLE'
      )
      if (error instanceof E_MASQUERADE_INVALID_TRANSITION) throw error
      throw new E_MASQUERADE_STORE_UNAVAILABLE()
    }
  }
  async #commit(
    owner: OwnerKey,
    previous: ModeRow | null,
    next: ModeRow,
    event: TransitionEvent
  ): Promise<void> {
    let outcome: 'applied' | 'conflict'
    try {
      outcome = await this.#stores.run((store) =>
        commitTransition(store, this.#dependencies, {
          owner,
          expected: previous?.revision ?? null,
          next,
          event,
        })
      )
    } catch (error) {
      if (!(error instanceof E_MASQUERADE_UNKNOWN_COMMIT))
        reportDiagnostic(this.#dependencies, 'store', 'compare_and_set', 'E_MASQUERADE_UNAVAILABLE')
      throw error
    }
    if (outcome === 'conflict') {
      await this.#read(owner)
      throw new E_MASQUERADE_CONTEXT_CHANGED()
    }
  }
  async #clear<Kind extends 'stopped' | 'expired' | 'invalidated'>(
    owner: OwnerKey,
    row: ActiveModeRow,
    kind: Kind,
    code: AuditOutcomeCode<Kind>
  ): Promise<IdleModeRow> {
    const event = this.#createAuditEvent({ owner, row, kind, outcomeCode: code })
    requireClockPastRow(this.#dependencies, row, event.at)
    const next = createIdleRowAfterTransition(row, event)
    event.revision = next.revision
    await this.#commit(owner, row, next, event)
    return next
  }
  async #inspect(
    id: string,
    inspectAccount = this.#config.authority.inspectAccount
  ): Promise<AccountSnapshot<User> | null> {
    try {
      const snapshot = await inspectAccount(id)
      if (!snapshot) return null
      requireValidSubject(snapshot.subject, this.#config.authority)
      if (typeof snapshot.active !== 'boolean') throw new E_MASQUERADE_AUTHORITY_FAILED()
      return snapshot
    } catch {
      reportDiagnostic(
        this.#dependencies,
        'authority',
        'inspect_account',
        'E_MASQUERADE_UNAVAILABLE'
      )
      throw new E_MASQUERADE_AUTHORITY_FAILED()
    }
  }
  #isEligibleActor(
    current: AccountSnapshot<User> | null,
    actor: Pick<Subject<User>, 'id' | 'incarnation'>
  ): current is AccountSnapshot<User> {
    return Boolean(
      current?.active &&
      current.subject.id === actor.id &&
      current.subject.incarnation === actor.incarnation
    )
  }
  async #checkMasqueradePermission(
    actor: Subject<User>,
    target: Subject<User>,
    details?: { request?: Request; reason?: string; transaction?: unknown }
  ): Promise<boolean> {
    try {
      const allowed =
        (await this.#config.permissions.canMasquerade({
          actor,
          target,
          ...details,
        })) === true
      if (!allowed)
        reportDiagnostic(
          this.#dependencies,
          'permissions',
          'can_masquerade',
          'E_MASQUERADE_NOT_ALLOWED'
        )
      return allowed
    } catch {
      reportDiagnostic(
        this.#dependencies,
        'permissions',
        'can_masquerade',
        'E_MASQUERADE_UNAVAILABLE'
      )
      throw new E_MASQUERADE_PERMISSION_FAILED()
    }
  }
  async #assertRequestPermission(
    actor: Subject<User>,
    target: Subject<User>,
    request: Request,
    scope?: { transaction: unknown }
  ): Promise<void> {
    if (!this.#config.permissions.canUseRequest) return
    let allowed
    try {
      allowed = await this.#config.permissions.canUseRequest({ actor, target, request, ...scope })
    } catch {
      reportDiagnostic(
        this.#dependencies,
        'permissions',
        'can_use_request',
        'E_MASQUERADE_UNAVAILABLE'
      )
      throw new E_MASQUERADE_PERMISSION_FAILED()
    }
    if (allowed !== true) {
      reportDiagnostic(
        this.#dependencies,
        'permissions',
        'can_use_request',
        'E_MASQUERADE_NOT_ALLOWED'
      )
      throw new E_MASQUERADE_NOT_ALLOWED()
    }
  }
  async #checkEditPermission(
    actor: Subject<User>,
    target: Subject<User>,
    details?: { request?: Request; reason?: string; transaction?: unknown }
  ): Promise<boolean> {
    try {
      const allowed =
        (await this.#config.permissions.canEdit?.({
          actor,
          target,
          ...details,
        })) === true
      if (!allowed)
        reportDiagnostic(this.#dependencies, 'permissions', 'can_edit', 'E_MASQUERADE_NOT_ALLOWED')
      return allowed
    } catch {
      reportDiagnostic(this.#dependencies, 'permissions', 'can_edit', 'E_MASQUERADE_UNAVAILABLE')
      throw new E_MASQUERADE_PERMISSION_FAILED()
    }
  }
  /**
   * Persisted projection only: projects an expired row as idle and never clears or invalidates.
   * Divergences from `activeMode` or admission fail closed on admission.
   */
  async status(request: Request): Promise<ModeView> {
    const actor = await this.#authenticateActor(request)
    const owner = this.#buildOwnerKey(actor)
    const row = await this.#read(owner)
    advanceRevision(row)
    if (row?.state === 'active' && isModeExpired(row, this.#readCurrentTimestamp()))
      return Object.freeze({ isMasquerading: false, contextToken: buildContextToken(owner, row) })
    return buildModeView(owner, row)
  }
  async start(request: Request, input: unknown): Promise<ModeView> {
    const actor = await this.#authenticateActor(request)
    const owner = this.#buildOwnerKey(actor)
    let phase: StartPhase = { kind: 'reading' }
    try {
      // §6.4 Any: an unavailable store or malformed row is 503.
      const row = await this.#read(owner)
      phase = { kind: 'read', row }
      // §7.1 step 1: input shape, then the expected context (§6.4 Any: mismatch is 409).
      const { fields, token } = requireControlFields(input, [
        'targetId',
        'reason',
        'durationSeconds',
        'expectedContext',
        'access',
      ])
      // FR-27: record bounded selection fields before freshness or policy checks in every state.
      const targetIdForAudit =
        typeof fields.targetId === 'number' && Number.isSafeInteger(fields.targetId)
          ? String(fields.targetId)
          : fields.targetId
      const attempted: AttemptedStart =
        targetIdForAudit === actor.id
          ? {}
          : {
              ...(isBoundedString(targetIdForAudit, 255) ? { targetId: targetIdForAudit } : {}),
              ...(fields.access === undefined ||
              fields.access === 'view' ||
              fields.access === 'edit'
                ? { access: fields.access ?? 'view' }
                : {}),
            }
      phase = { kind: 'parsed', row, attempted }
      requireControlToken(token, buildContextToken(owner, row))
      // §6.4 Any: a revision at Number.MAX_SAFE_INTEGER fails closed.
      advanceRevision(row)
      // §7.1 step 1, I06: an expired row resolves to idle first, then 409; never start from it.
      if (row?.state === 'active' && isModeExpired(row, this.#readCurrentTimestamp())) {
        const idle = await this.#clear(owner, row, 'expired', 'expired')
        phase = { kind: 'expired', row: idle, attempted }
        throw new E_MASQUERADE_CONTEXT_CHANGED()
      }
      // §6.4 Active: any second start is 409 with no replacement or extension (I02).
      if (row?.state === 'active') throw new E_MASQUERADE_ALREADY_ACTIVE()
      // §7.1 step 3 reason requirement, §14.1 access and the duration bounds.
      const { targetId, reason, duration, access } = requireStartSelection(fields, {
        actorId: actor.id,
        defaultDuration: this.#config.durationSeconds!,
        maxDuration: this.#config.maxDurationSeconds!,
        reasonRequirement: this.#config.reason!,
      })
      // §7.1 step 2: both accounts come from inspectAccount; a throw is 503.
      const currentActor = await this.#inspect(actor.id)
      const target = await this.#inspect(targetId)
      // §7.3: self-targeting is invalid input.
      if (target?.subject.id === actor.id) throw new E_MASQUERADE_INVALID_INPUT()
      // §7.1 step 2: a missing or ineligible actor or target gets the generic denial.
      if (!this.#isEligibleActor(currentActor, actor) || !target?.active)
        throw new E_MASQUERADE_NOT_ALLOWED()
      // §6.4 Absent/idle: start requires canMasquerade to return true (§7.1 step 3).
      const details = reason === null ? { request } : { request, reason }
      if (!(await this.#checkMasqueradePermission(currentActor.subject, target.subject, details)))
        throw new E_MASQUERADE_NOT_ALLOWED()
      // §14.1: an edit start needs canEdit true, after canMasquerade and before canUseRequest.
      if (
        access === 'edit' &&
        !(await this.#checkEditPermission(currentActor.subject, target.subject, details))
      )
        throw new E_MASQUERADE_NOT_ALLOWED()
      // §7.1 step 3: canUseRequest when configured.
      await this.#assertRequestPermission(currentActor.subject, target.subject, request)
      // §7.1 step 3, I11: only the stamp hashes are kept.
      const actorHash = this.#hashStamp(currentActor.securityStamp)
      const targetHash = this.#hashStamp(target.securityStamp)
      const event = this.#createAuditEvent({
        owner,
        row,
        kind: 'started',
        outcomeCode: 'started',
        reason: reason ?? undefined,
      })
      requireClockPastRow(this.#dependencies, row, event.at)
      const next: ActiveModeRow = {
        ...owner,
        state: 'active',
        access,
        revision: advanceRevision(row),
        revisionNonce: randomBytes(16).toString('hex'),
        modeId: randomUUID(),
        lastTransitionId: event.id,
        updatedAt: event.at,
        targetId: target.subject.id,
        targetIncarnation: target.subject.incarnation,
        actorStampHash: actorHash,
        targetStampHash: targetHash,
        reason,
        startedAt: event.at,
        expiresAt: new Date(Date.parse(event.at) + duration * 1000).toISOString(),
      }
      Object.assign(event, {
        modeId: next.modeId,
        targetId: next.targetId,
        targetIncarnation: next.targetIncarnation,
        access: next.access,
        revision: next.revision,
      })
      // §7.1 step 4, I05: CAS against the observed revision; a conflict is 409.
      await this.#commit(owner, row, next, event)
      return buildModeView(owner, next)
    } catch (error) {
      // I09: an indeterminate commit may have applied, so it records no denial.
      if (error instanceof E_MASQUERADE_UNKNOWN_COMMIT) throw error
      return this.#denyControl(
        'start',
        owner,
        phase.kind === 'reading' ? null : phase.row,
        error,
        phase.kind === 'parsed' || phase.kind === 'expired' ? phase.attempted : undefined
      )
    }
  }
  async stop(request: Request, input: unknown): Promise<ModeView> {
    const actor = await this.#authenticateActor(request)
    const owner = this.#buildOwnerKey(actor)
    let phase: StopPhase = { kind: 'reading' }
    try {
      // §6.4 Any: an unavailable store or malformed row is 503.
      const row = await this.#read(owner)
      phase = { kind: 'read', row }
      // §7.3: stop accepts only the expected context.
      const { token } = requireControlFields(input, ['expectedContext'])
      // §7.3: a stale stop never clears a newer mode (§6.4 Any: mismatch is 409).
      requireControlToken(token, buildContextToken(owner, row))
      // §6.4 Any: a revision at Number.MAX_SAFE_INTEGER fails closed.
      advanceRevision(row)
      // §6.4 Idle/absent: 200 idle, no revision change, one control_noop record.
      if (!row || row.state === 'idle') {
        phase = { kind: 'no_op' }
        await this.#recordControlOutcome({ owner, row, kind: 'control_noop', outcomeCode: 'idle' })
        return buildModeView(owner, row)
      }
      // I06: a lapsed mode is recorded as expired, as admission, prune and the CLI record it.
      if (isModeExpired(row, this.#readCurrentTimestamp()))
        return buildModeView(owner, await this.#clear(owner, row, 'expired', 'expired'))
      // §6.4 Active: idle with one stopped event; I08: no target load or host callback.
      return buildModeView(owner, await this.#clear(owner, row, 'stopped', 'stopped'))
    } catch (error) {
      // A failed control_noop record is not also a denial; an unknown commit may have applied.
      if (phase.kind === 'no_op' || error instanceof E_MASQUERADE_UNKNOWN_COMMIT) throw error
      return this.#denyControl('stop', owner, phase.kind === 'reading' ? null : phase.row, error)
    }
  }

  async #denyControl(
    operation: 'start' | 'stop',
    owner: OwnerKey,
    row: ModeRow | null,
    error: unknown,
    attempted?: AttemptedStart
  ): Promise<never> {
    const denial =
      error instanceof MasqueradeRequestException ? error : new E_MASQUERADE_UNAVAILABLE()
    reportDiagnostic(this.#dependencies, 'control', operation, denial.code)
    await this.#recordControlOutcome({
      owner,
      row,
      kind: operation === 'start' ? 'start_denied' : 'stop_denied',
      outcomeCode: denial.code,
      attempted,
    })
    throw denial
  }

  /**
   * §7.2 business admission through admit(), once per request (I10). Performs admission only (no
   * effective-route selection, context tokens or route markers); business code reads identity from
   * `ctx.auth` on an effective route after `MasqueradeContextMiddleware` has run. Admission applies
   * policy and owns invalidation; every divergence from `status` or `activeMode` fails closed.
   */
  async resolve(request: Request): Promise<ResolvedContext> {
    const admitted = await this[admitOnce](request)
    return admitted.context
  }
  /**
   * View of this request's admitted snapshot. Performs admission only (no effective-route
   * selection, context tokens or route markers), so it is safe for status screens; business code
   * reads identity from `ctx.auth` on an effective route after `MasqueradeContextMiddleware`.
   */
  async resolveView(request: Request): Promise<ModeView> {
    const outcome = await this.#observeAdmission(request)
    if (outcome.kind === 'admitted') return outcome.admission.view
    if (outcome.idleView) return outcome.idleView
    throw outcome.cause
  }
  async assertActiveInTransaction(request: Request, transaction: unknown): Promise<void> {
    const outcome = this.#admissionsByRequest.get(request)
    // The host may already hold a write lock needed by pending admission.
    if (!outcome || outcome.kind === 'pending') throw new E_MASQUERADE_CONTEXT_CHANGED()
    if (outcome.kind === 'rejected') throw outcome.cause
    const { actor, context } = outcome.admission
    if (!context.isMasquerading) throw new E_MASQUERADE_CONTEXT_CHANGED()
    if (context.access !== 'edit') throw new E_MASQUERADE_ACTION_BLOCKED('view_only')

    const owner = this.#buildOwnerKey(actor)
    const row = await this.#readForUpdate(owner, transaction)
    if (
      row?.state !== 'active' ||
      row.access !== 'edit' ||
      row.modeId !== context.modeId ||
      row.targetId !== context.effectiveId ||
      row.targetIncarnation !== context.effectiveIncarnation ||
      buildContextToken(owner, row) !== context.contextToken
    )
      throw new E_MASQUERADE_CONTEXT_CHANGED()
    advanceRevision(row)

    const inspect = this.#config.authority.inspectAccountInTransaction
    if (!inspect) {
      reportDiagnostic(
        this.#dependencies,
        'authority',
        'inspect_account',
        'E_MASQUERADE_UNAVAILABLE'
      )
      throw new E_MASQUERADE_AUTHORITY_FAILED()
    }
    const result = await this.#checkActiveAdmission(actor, row, request, {
      transaction,
      inspectAccount: (id) => inspect(id, transaction),
    })
    // The host rolls back this transaction on denial. Ordinary admission owns invalidation.
    if (result.kind === 'invalidated') throw new E_MASQUERADE_CONTEXT_CHANGED()
  }
  async #readForUpdate(owner: OwnerKey, transaction: unknown): Promise<ModeRow | null> {
    try {
      // A store without the capability is a setup fault, not a failure that a reopen can mend.
      const { readForUpdate } = await this.#stores.current()
      if (!readForUpdate) throw new E_MASQUERADE_STORE_UNAVAILABLE()
      const row = await this.#stores.run((store) => readForUpdate.call(store, owner, transaction))
      return requireValidModeRow(row, owner)
    } catch (error) {
      if (error instanceof InvalidArgumentsException) throw error
      reportDiagnostic(this.#dependencies, 'store', 'read_for_update', 'E_MASQUERADE_UNAVAILABLE')
      throw new E_MASQUERADE_STORE_UNAVAILABLE()
    }
  }
  async [admitOnce](request: Request): Promise<RequestAdmission<User>> {
    const outcome = await this.#observeAdmission(request)
    if (outcome.kind === 'rejected') throw outcome.cause
    return outcome.admission
  }
  #observeAdmission(request: Request): Promise<AdmissionOutcome<User>> {
    const memo = this.#admissionsByRequest.get(request)
    if (memo) return memo.kind === 'pending' ? memo.promise : Promise.resolve(memo)
    // A rejected request must never retry under the identity created by its own invalidation.
    const promise = this.#admit(request)
      .catch((cause: unknown): AdmissionOutcome<User> => ({ kind: 'rejected', cause }))
      .then((outcome) => {
        this.#admissionsByRequest.set(request, outcome)
        return outcome
      })
    this.#admissionsByRequest.set(request, { kind: 'pending', promise })
    return promise
  }
  async #admit(request: Request): Promise<AdmissionOutcome<User>> {
    const actor = await this.#authenticateActor(request)
    const owner = this.#buildOwnerKey(actor)
    // §7.2 step 1: read the owner row on every request; no cross-request allow cache.
    const row = await this.#read(owner)
    // §6.4 Any: a revision at Number.MAX_SAFE_INTEGER fails closed.
    advanceRevision(row)
    if (row?.state !== 'active') {
      return { kind: 'admitted', admission: buildAdmittedProjection(owner, row, actor, actor) }
    }
    const result = await this.#checkActiveAdmission(actor, row, request)
    if (result.kind === 'verified') {
      return {
        kind: 'admitted',
        admission: buildAdmittedProjection(owner, row, actor, result.effective),
      }
    }
    const { code } = result
    const idle =
      code === 'expired'
        ? await this.#clear(owner, row, 'expired', code)
        : await this.#clear(owner, row, 'invalidated', code)
    return {
      kind: 'rejected',
      cause: new E_MASQUERADE_CONTEXT_CHANGED(),
      idleView: buildModeView(owner, idle),
    }
  }
  async #checkActiveAdmission(
    actor: Subject<User>,
    row: ActiveModeRow,
    request: Request,
    scope?: TransactionScope<User>
  ): Promise<
    | { kind: 'verified'; effective: Subject<User> }
    | { kind: 'invalidated'; code: AdmissionInvalidation }
  > {
    const assessment = await this.#assessActiveMode(row, actor, scope)
    if (assessment.kind === 'expired') return { kind: 'invalidated', code: 'expired' }
    if (assessment.kind === 'invalidated_pending') {
      return { kind: 'invalidated', code: assessment.code }
    }
    const { actor: currentActor, target } = assessment
    const details = scope && { transaction: scope.transaction }
    if (!(await this.#checkMasqueradePermission(currentActor, target, details))) {
      return { kind: 'invalidated', code: 'policy_denied' }
    }
    // §14.1: an edit mode also needs canEdit true; it is never downgraded to view.
    if (
      row.access === 'edit' &&
      !(await this.#checkEditPermission(currentActor, target, details))
    ) {
      return { kind: 'invalidated', code: 'edit_denied' }
    }
    // §6.4 Active: canUseRequest false rejects this request only; the mode is unchanged.
    await this.#assertRequestPermission(currentActor, target, request, details)
    if (isModeExpired(row, this.#readCurrentTimestamp())) {
      return { kind: 'invalidated', code: 'expired' }
    }
    return { kind: 'verified', effective: target }
  }

  async #assessActiveMode(
    row: ActiveModeRow,
    actor: Pick<Subject<User>, 'id' | 'incarnation'>,
    scope?: TransactionScope<User>
  ): Promise<ActiveAssessment<User>> {
    // §7.2 step 3, I06: do not inspect accounts once the deadline has been reached.
    if (isModeExpired(row, this.#readCurrentTimestamp())) return { kind: 'expired' }
    const currentActor = await this.#inspect(actor.id, scope?.inspectAccount)
    const target = await this.#inspect(row.targetId, scope?.inspectAccount)
    if (!this.#isEligibleActor(currentActor, actor))
      return { kind: 'invalidated_pending', code: 'actor_ineligible' }
    if (
      !target?.active ||
      target.subject.id !== row.targetId ||
      target.subject.incarnation !== row.targetIncarnation
    )
      return { kind: 'invalidated_pending', code: 'target_ineligible' }
    if (this.#hashStamp(currentActor.securityStamp) !== row.actorStampHash)
      return { kind: 'invalidated_pending', code: 'actor_stamp' }
    if (this.#hashStamp(target.securityStamp) !== row.targetStampHash)
      return { kind: 'invalidated_pending', code: 'target_stamp' }
    return { kind: 'verified', actor: currentActor.subject, target: target.subject }
  }
}
