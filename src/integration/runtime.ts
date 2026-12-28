import type { HttpContext, RouteGroup, Router } from '@adonisjs/core/http'
import type { MasqueradeConfig, MasqueradeService, MasqueradeRoutesOptions } from '../types.ts'
import type { OwnerKey, PruneOptions, PruneResult } from '../types.ts'
import type { RequestAdmission, RouteGuardSelection } from '../types.ts'

/**
 * Resolve the registered runtime through the Masquerade container service.
 *
 * @example
 * ```ts
 * import { MasqueradeRuntime } from '@kevinjohn/adonisjs-masquerade'
 *
 * const runtime: MasqueradeRuntime = await app.container.make('masquerade.runtime')
 * const status = await runtime.service.status(ctx)
 * ```
 */
export abstract class MasqueradeRuntime<User = unknown> {
  declare readonly service: MasqueradeService<HttpContext>
  /** The validated configuration, with `authority` and `permissions` resolved. */
  declare readonly config: MasqueradeConfig<User, HttpContext> &
    Required<Pick<MasqueradeConfig<User, HttpContext>, 'authority' | 'permissions'>>
  declare readonly effectiveGuardName: string
  declare readonly effectiveGuardNames: readonly string[]
  /**
   * Classify the matched route's auth guards as `none`, `raw`, `effective` or `ambiguous`.
   *
   * @example
   * ```ts
   * const selection = runtime.selectGuard(ctx)
   * ```
   */
  abstract selectGuard(ctx: HttpContext): RouteGuardSelection
  /**
   * Admit the request once, as `MasqueradeService.resolve` does, and keep the effective subject.
   *
   * Performs admission only: it does not enforce effective-route selection, context tokens or route
   * markers. Business code reads identity from `ctx.auth` on an effective route after
   * `MasqueradeContextMiddleware` has run; `service.resolveView` is safe for status screens.
   *
   * Admission applies policy (`canMasquerade`, `canEdit`, `canUseRequest`) and owns invalidation,
   * clearing expired or globally invalid modes. Every divergence from `status` or `activeMode`
   * fails closed.
   *
   * @example
   * ```ts
   * const { effective } = await runtime.admit(ctx)
   * ```
   */
  abstract admit(ctx: HttpContext): Promise<RequestAdmission<User>>
  /**
   * Whether the owner has an unexpired mode with eligible accounts and unchanged security stamps.
   *
   * Checks account eligibility and security stamps without mutating or clearing the mode row, and
   * does not run permission callbacks — this is the read-only check used by the Account Kit
   * blocker. Admission applies policy and owns invalidation; every divergence fails closed.
   *
   * @example
   * ```ts
   * const active = await runtime.activeMode(owner)
   * ```
   */
  abstract activeMode(owner: OwnerKey): Promise<boolean>
  /**
   * Authenticate the actor through the route's raw guard without mode admission.
   *
   * @example
   * ```ts
   * const { id } = await runtime.actor(ctx)
   * ```
   */
  abstract actor(ctx: HttpContext): Promise<{ id: string; incarnation: string }>
  /**
   * Mount `GET /`, `POST /start` and `POST /stop` on the package controller behind the raw guard,
   * with separate start and stop limiters. Returns the group so the host can add middleware. The
   * runtime requires a raw guard with a native adapter before mounting the group.
   *
   * @example
   * ```ts
   * runtime.registerRoutes(router, {
   *   auth: middleware.auth,
   *   guard: 'web',
   *   startLimiter: startMasqueradeLimiter,
   *   stopLimiter: stopMasqueradeLimiter,
   * })
   * ```
   */
  abstract registerRoutes<Guard extends string>(
    router: Router,
    options: MasqueradeRoutesOptions<Guard>
  ): RouteGroup
  /**
   * Run one bounded housekeeping pass, as `masquerade:prune` does: delete audit events past the
   * configured retention, then expire one batch of lapsed modes. It covers every namespace visible
   * through the configured store. The host schedules it; the package starts no timer.
   *
   * Throws `errors.E_MASQUERADE_PRUNE_PROGRESS` with the confirmed counts when an operation fails
   * part-way or a row had to be skipped, `InvalidArgumentsException` when `batchSize` is out of
   * range, `errors.E_MASQUERADE_CLOCK_INVALID` for an invalid `now`,
   * `errors.E_MASQUERADE_INVALID_STORE` when the store cannot prune, and
   * `errors.E_MASQUERADE_STORE_UNAVAILABLE` when a failed store cannot be reopened.
   *
   * @example
   * ```ts
   * const { expired, eventsDeleted } = await runtime.prune({ batchSize: 100 })
   * ```
   */
  abstract prune(options?: PruneOptions): Promise<PruneResult>
}

export function resolveRuntime(ctx: HttpContext): Promise<MasqueradeRuntime> {
  return ctx.containerResolver.make('masquerade.runtime')
}
