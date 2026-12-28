import { errors as authErrors } from '@adonisjs/auth'
import { Exception, RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import type { PrunePhase } from './prune.ts'
import type { PruneResult } from './types.ts'
import type { StopPhase } from './stop_modes.ts'

import type {
  MasqueradeBlockedBy,
  MasqueradeErrorCode,
  MasqueradeSetupErrorField,
} from './error_types.ts'
import { CONTEXT_HEADER } from './http/context_protocol.ts'

/** Shared HTTP response and translation handling for Masquerade request failures. */
/** @internal */
export abstract class MasqueradeRequestException extends Exception {
  declare readonly code: MasqueradeErrorCode
  declare readonly status: number
  readonly identifier: string
  #englishMessage: string

  constructor(options?: { cause?: unknown }) {
    super(undefined, options)
    this.identifier = `errors.${this.code}`
    this.#englishMessage = this.message
  }

  /** Resolve host translations with the fixed public English fallback. */
  getResponseMessage(ctx: HttpContext): string {
    const i18n = (ctx as { i18n?: unknown }).i18n as
      { t?(id: string, data: Record<string, unknown>, fallback: string): string } | undefined
    if (typeof i18n?.t === 'function')
      return i18n.t(`errors.${this.code}`, {}, this.#englishMessage)
    return this.#englishMessage
  }

  /** AdonisJS self-handling: a no-store JSON response with the stable code and message. */
  handle(_error: unknown, ctx: HttpContext): void {
    ctx.response.header('Cache-Control', 'no-store')
    ctx.response.vary(['Accept', CONTEXT_HEADER])
    ctx.response.status(this.status).json({
      errors: [
        { code: this.code, message: this.getResponseMessage(ctx), ...this.responseDetails() },
      ],
    })
  }

  /** @internal */
  protected responseDetails(): Record<string, string> {
    return {}
  }
}

class UnauthenticatedException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_UNAUTHENTICATED'
  static status = 401
  static message = 'Actor authentication required'
}

class NotAllowedException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_NOT_ALLOWED'
  static status = 403
  static message = 'Masquerade is not allowed'
}

class ActionBlockedException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_ACTION_BLOCKED'
  static status = 403
  static message = 'Action is blocked while masquerading'

  constructor(readonly blockedBy: MasqueradeBlockedBy) {
    super()
  }

  /** @internal */
  protected override responseDetails() {
    return { blockedBy: this.blockedBy }
  }
}

class AlreadyActiveException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_ALREADY_ACTIVE'
  static status = 409
  static message = 'Masquerade is already active'
}

class ContextChangedException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_CONTEXT_CHANGED'
  static status = 409
  static message = 'Masquerade context changed'
}

class InvalidInputException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_INVALID_INPUT'
  static status = 422
  static message = 'Invalid masquerade input'
}

// Shares E_MASQUERADE_INVALID_INPUT so responses do not distinguish unknown accounts from malformed input.
class UnknownActorAccountException extends InvalidInputException {}

class NativeUnauthorizedException extends authErrors.E_UNAUTHORIZED_ACCESS {
  static code = 'E_UNAUTHORIZED_ACCESS'
  static status = 401
}

/** The operator's account could not be resolved to a current incarnation. */
export const E_MASQUERADE_UNKNOWN_ACTOR_ACCOUNT = UnknownActorAccountException

/** Native credential failure, retaining the Auth exception handler and guard-specific response. */
export const E_UNAUTHORIZED_ACCESS = NativeUnauthorizedException

class ContextRequiredException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_CONTEXT_REQUIRED'
  static status = 428
  static message = 'Masquerade context required'
}

// One 503 code for every unrecognised failure conceals which store, callback or setting failed.
// Each subclass names one cause for the host and keeps that code, status and message.
class UnavailableException extends MasqueradeRequestException {
  static code = 'E_MASQUERADE_UNAVAILABLE'
  static status = 503
  static message = 'Masquerade is unavailable'
}

class StoreUnavailableException extends UnavailableException {}

class ClockInvalidException extends UnavailableException {}

class AuthorityFailedException extends UnavailableException {}

class PermissionFailedException extends UnavailableException {}

class ActorAuthenticationFailedException extends UnavailableException {}

class GuardWiringException extends UnavailableException {}

class AccountKitRoutesException extends UnavailableException {}

class InvalidTransitionException extends UnavailableException {}

class StopConflictException extends UnavailableException {}

class InvalidConfigurationException extends RuntimeException {
  static code = 'E_MASQUERADE_INVALID_CONFIGURATION'
  static status = 500
  static message = 'Invalid masquerade configuration'

  constructor(readonly field: MasqueradeSetupErrorField) {
    super(`Invalid masquerade configuration: ${field}`)
  }
}

class InvalidStoreException extends RuntimeException {
  static code = 'E_MASQUERADE_INVALID_STORE'
  static status = 500
  static message = 'Invalid masquerade store for environment'

  constructor(readonly field: MasqueradeSetupErrorField) {
    super(`Invalid masquerade store for environment: ${field}`)
  }
}

// Conceals store and commit-phase failure details behind E_MASQUERADE_UNAVAILABLE while retaining internal recovery state.
class UnknownCommitException extends UnavailableException {}

class InvalidModeRowException extends Exception {
  static code = 'E_MASQUERADE_INVALID_MODE_ROW'
  static status = 503
  static message = 'Masquerade is unavailable'

  constructor() {
    super()
  }

  /** Respond with the ordinary `E_MASQUERADE_UNAVAILABLE` body, hiding storage details. */
  handle(error: unknown, ctx: HttpContext): void {
    new UnavailableException().handle(error, ctx)
  }
}

// The HTTP body keeps the static message, captured before these constructors set their own.
class StopProgressException extends UnavailableException {
  constructor(
    readonly phase: StopPhase,
    readonly stopped: number,
    override readonly cause: unknown,
    readonly expired: number = 0
  ) {
    super()
    this.message =
      `Stop failed during ${phase}: confirmed stopped ${stopped} mode(s)` +
      (expired ? ` and cleared ${expired} expired mode(s)` : '') +
      `.${this.indeterminate ? ' The failed transition may also have committed.' : ''}`
  }

  get indeterminate(): boolean {
    return this.phase === 'stop_commit' && this.cause instanceof E_MASQUERADE_UNKNOWN_COMMIT
  }
}

class PruneProgressException extends UnavailableException {
  readonly skippedPhase?: PrunePhase

  constructor(
    readonly phase: PrunePhase,
    readonly completed: Pick<PruneResult, 'expired' | 'eventsDeleted'>,
    readonly indeterminate: boolean = false,
    options?: { cause?: unknown; skippedPhase?: PrunePhase }
  ) {
    super(options)
    this.skippedPhase = options?.skippedPhase
    this.message =
      `Prune failed during ${phase}: confirmed expired ${completed.expired} mode(s); ` +
      `confirmed deleted ${completed.eventsDeleted} event(s).` +
      (indeterminate ? ' The failed operation may also have committed.' : '') +
      (options?.skippedPhase
        ? ` Earlier row(s) were also skipped during ${options.skippedPhase}.`
        : '')
  }
}

/**
 * Actor authentication required.
 * @class
 */
export const E_MASQUERADE_UNAUTHENTICATED = UnauthenticatedException

/**
 * Masquerade is not allowed.
 * @class
 */
export const E_MASQUERADE_NOT_ALLOWED = NotAllowedException

/**
 * Action is blocked while masquerading.
 * @class
 */
export const E_MASQUERADE_ACTION_BLOCKED = ActionBlockedException

/**
 * Masquerade is already active.
 * @class
 */
export const E_MASQUERADE_ALREADY_ACTIVE = AlreadyActiveException

/**
 * Masquerade context changed.
 * @class
 */
export const E_MASQUERADE_CONTEXT_CHANGED = ContextChangedException

/**
 * Invalid masquerade input.
 * @class
 */
export const E_MASQUERADE_INVALID_INPUT = InvalidInputException

/**
 * Masquerade context required.
 * @class
 */
export const E_MASQUERADE_CONTEXT_REQUIRED = ContextRequiredException

/**
 * Masquerade is unavailable. The base of every `E_MASQUERADE_UNAVAILABLE` cause class; thrown
 * itself only for an unrecognised failure.
 * @class
 */
export const E_MASQUERADE_UNAVAILABLE = UnavailableException

/**
 * The control store could not open, read or write, or answered outside its contract, including a
 * malformed stored row. Its code,
 * status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_STORE_UNAVAILABLE = StoreUnavailableException

/**
 * The clock returned an invalid instant or one outside four-digit years, or runs behind the mode's
 * last update, so a transition would move it back in time. Keep node clocks synchronised. Its code,
 * status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_CLOCK_INVALID = ClockInvalidException

/**
 * A host authority callback threw or answered outside its contract: account lookup, identifier,
 * incarnation, activity or security stamp. Its code, status and response are
 * `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_AUTHORITY_FAILED = AuthorityFailedException

/**
 * A host permission callback threw. A refusal is `E_MASQUERADE_NOT_ALLOWED` instead. Its code,
 * status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_PERMISSION_FAILED = PermissionFailedException

/**
 * The raw actor guard failed for a reason other than missing credentials. Credential failures keep
 * `E_UNAUTHORIZED_ACCESS`. Its code, status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_ACTOR_AUTHENTICATION_FAILED = ActorAuthenticationFailedException

/**
 * The route, its guards or the context middleware are wired so that one actor guard cannot be
 * selected for the request. Its code, status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_GUARD_WIRING = GuardWiringException

/**
 * The managed Account Kit route registration could not be verified. Its code, status and response
 * are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_ACCOUNT_KIT_ROUTES = AccountKitRoutesException

/**
 * A transition or control outcome failed its state rules (also when a bundled store refuses it),
 * a revision is exhausted, or an active-mode batch returned a row that is not a valid active mode.
 * Its code, status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_INVALID_TRANSITION = InvalidTransitionException

/**
 * A single-actor stop kept losing its conditional write to concurrent transitions. Its code,
 * status and response are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_STOP_CONFLICT = StopConflictException

/**
 * Invalid masquerade configuration: `authority` or `permissions` is missing, or the
 * `LucidControlStore` options are invalid (`.field` is `store`). The message and `.field` name the
 * field. Field checks in `defineConfig` throw `InvalidArgumentsException`.
 * @class
 */
export const E_MASQUERADE_INVALID_CONFIGURATION = InvalidConfigurationException

/**
 * Invalid masquerade store for environment: absent, test-only outside tests, or missing a method
 * its caller needs. The message and `.field` name the field. Field checks in `defineConfig` throw
 * `InvalidArgumentsException`.
 * @class
 */
export const E_MASQUERADE_INVALID_STORE = InvalidStoreException

/**
 * A transition whose commit could not be confirmed. Its response is `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_UNKNOWN_COMMIT = UnknownCommitException

/**
 * A persisted mode row outside the stored contract. Its HTTP response is the ordinary
 * `E_MASQUERADE_UNAVAILABLE` body, so clients never see storage details.
 * @class
 */
export const E_MASQUERADE_INVALID_MODE_ROW = InvalidModeRowException

/**
 * Progress confirmed before a stop failed: stopped and expired counts, the phase and the cause.
 * Its message names them; its code and HTTP body are `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_STOP_PROGRESS = StopProgressException

/**
 * Counts confirmed before prune failed, with the phase and the cause. When the pass failed only
 * because it skipped malformed or unadvanceable rows, the phase names the skip and the cause is
 * the first skipped row's error. Its message names them; its code and HTTP body are
 * `E_MASQUERADE_UNAVAILABLE`.
 * @class
 */
export const E_MASQUERADE_PRUNE_PROGRESS = PruneProgressException
