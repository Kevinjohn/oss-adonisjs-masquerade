import { configProvider } from '@adonisjs/core'
import type { ApplicationService, ConfigProvider } from '@adonisjs/core/types'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { E_MASQUERADE_INVALID_CONFIGURATION } from './errors.ts'
import type {
  ControlStore,
  MasqueradeConfig,
  MasqueradeConfigOptions,
  MasqueradeLogger,
  RequestControlStore,
} from './types.ts'
import { isBoundedString } from './bounded_string.ts'
import { isPersistedNamespaceV1, MAX_MODE_SECONDS } from './mode_limits.ts'
import type { MasqueradeSetupErrorField } from './error_types.ts'

/** One hundred years; a longer window has no prunable cutoff on every supported store. */
const MAX_RETENTION_DAYS = 36_500

/** A configuration whose `authority` and `permissions` are present. */
export type CompleteMasqueradeConfig<
  User,
  Request,
  Store extends RequestControlStore = ControlStore,
> = MasqueradeConfig<User, Request, Store> &
  Required<Pick<MasqueradeConfig<User, Request, Store>, 'authority' | 'permissions'>>

/** Every configuration field `validateConfig` checks, named in its exception message. */
type ConfigFieldName =
  | MasqueradeSetupErrorField
  | 'config'
  | 'logger'
  | 'authority.namespace'
  | 'authority.guard'
  | 'authority.incarnation'
  | 'authority.inspectAccount'
  | 'authority.inspectAccountInTransaction'
  | 'permissions.canMasquerade'
  | 'permissions.canEdit'
  | 'permissions.canUseRequest'
  | 'durationSeconds'
  | 'maxDurationSeconds'
  | 'reason'
  | 'contextEnforcement'
  | 'retention'
  | 'retention.days'
  | 'bar'
  | 'bar.enabled'
  | 'bar.position'
  | 'bar.scope'
  | 'bar.shadowDom'
  | 'bar.stopUrl'
  | 'bar.redirectAfterStop'
  | 'bar.describeTarget'
  | 'bar.source'
  | 'bar.render'

const fail = (field: ConfigFieldName): never => {
  throw new InvalidArgumentsException(`Invalid masquerade configuration: ${field}`)
}

// A callable value with `info` and `error` methods is a logger, not a factory.
const isLogger = (value: unknown): value is MasqueradeLogger =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  typeof (value as MasqueradeLogger).info === 'function' &&
  typeof (value as MasqueradeLogger).error === 'function'

/** Require the fields `MasqueradeCallbackRegistration` or the native adapter may supply. */
export function completeConfig<User, Request, Store extends RequestControlStore>(
  config: MasqueradeConfig<User, Request, Store>
): CompleteMasqueradeConfig<User, Request, Store> {
  if (!config.authority) throw new E_MASQUERADE_INVALID_CONFIGURATION('authority')
  if (!config.permissions) throw new E_MASQUERADE_INVALID_CONFIGURATION('permissions')
  return config as CompleteMasqueradeConfig<User, Request, Store>
}

/**
 * Validate synchronously and return an AdonisJS config provider. The store receives the booted application. `authority` and
 * `permissions` may be left out when the native adapter and `MasqueradeCallbackRegistration` supply them.
 *
 * @throws {InvalidArgumentsException} When a field check fails; the message names the field.
 *
 * @example
 * ```ts
 * import { defineConfig } from '@kevinjohn/adonisjs-masquerade'
 * import { LucidControlStore } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
 * import { Database } from '@adonisjs/lucid/database'
 *
 * export default defineConfig({
 *   store: async (app) => {
 *     const database = await app.container.make(Database)
 *     return new LucidControlStore(database.connection())
 *   },
 *   contextEnforcement: 'enforce',
 *   retention: { days: 30 },
 * })
 * ```
 */
export function defineConfig<User, Request, Store extends RequestControlStore = ControlStore>(
  config: MasqueradeConfigOptions<User, Request, Store>
): ConfigProvider<MasqueradeConfig<User, Request, Store>> {
  const validated = validateConfigFields(config, true)
  const openStore = config.store.bind(config)
  const openLogger =
    typeof config.logger === 'function' && !isLogger(config.logger)
      ? config.logger.bind(config)
      : undefined
  return configProvider.create(async (app) => {
    const logger = openLogger ? await openLogger(app) : validated.logger
    if (openLogger && !isLogger(logger)) fail('logger')
    return Object.freeze({
      ...validated,
      ...(logger ? { logger } : {}),
      store: () => openStore(app),
    })
  })
}

/** Resolve the package config after AdonisJS has registered the application services. */
export async function resolveMasqueradeConfig<Request>(app: ApplicationService) {
  const configured = await configProvider.resolve<MasqueradeConfig<unknown, Request>>(
    app,
    app.config.get('masquerade')
  )
  if (!configured)
    throw new InvalidArgumentsException('Invalid masquerade configuration: use defineConfig')
  return configured
}

export function validateConfig<User, Request, Store extends RequestControlStore>(
  config: MasqueradeConfig<User, Request, Store>
): MasqueradeConfig<User, Request, Store> {
  const validated = validateConfigFields(config, false)
  return Object.freeze({ ...validated, store: config.store.bind(config) })
}

function validateConfigFields<User, Request, Store extends RequestControlStore>(
  config: MasqueradeConfigOptions<User, Request, Store>,
  allowLoggerFactory: boolean
): Omit<MasqueradeConfig<User, Request, Store>, 'store'> {
  if (
    !config ||
    Object.keys(config).some(
      (key) =>
        ![
          'authority',
          'permissions',
          'store',
          'durationSeconds',
          'maxDurationSeconds',
          'contextEnforcement',
          'retention',
          'reason',
          'logger',
          'bar',
        ].includes(key)
    )
  )
    fail('config')
  const { authority, permissions } = config
  if (authority !== undefined) {
    if (!authority) fail('authority')
    if (
      Object.keys(authority).some(
        (key) =>
          ![
            'namespace',
            'guard',
            'incarnation',
            'inspectAccount',
            'inspectAccountInTransaction',
          ].includes(key)
      )
    )
      fail('authority')
    if (!isPersistedNamespaceV1(authority.namespace)) fail('authority.namespace')
    if (!isBoundedString(authority.guard, 128)) fail('authority.guard')
    if (!(authority.incarnation === 'id' || typeof authority.incarnation === 'function'))
      fail('authority.incarnation')
    if (typeof authority.inspectAccount !== 'function') fail('authority.inspectAccount')
    if (
      authority.inspectAccountInTransaction !== undefined &&
      typeof authority.inspectAccountInTransaction !== 'function'
    )
      fail('authority.inspectAccountInTransaction')
  }
  if (permissions !== undefined) {
    if (!permissions) fail('permissions')
    if (typeof permissions.canMasquerade !== 'function') fail('permissions.canMasquerade')
    if (
      Object.keys(permissions).some(
        (key) => !['canMasquerade', 'canEdit', 'canUseRequest'].includes(key)
      )
    )
      fail('permissions')
    if (permissions.canEdit !== undefined && typeof permissions.canEdit !== 'function')
      fail('permissions.canEdit')
    if (permissions.canUseRequest !== undefined && typeof permissions.canUseRequest !== 'function')
      fail('permissions.canUseRequest')
  }
  if (typeof config.store !== 'function') fail('store')
  if (
    config.logger !== undefined &&
    !(allowLoggerFactory && typeof config.logger === 'function') &&
    !isLogger(config.logger)
  )
    fail('logger')
  const max = config.maxDurationSeconds === undefined ? MAX_MODE_SECONDS : config.maxDurationSeconds
  const duration = config.durationSeconds === undefined ? 900 : config.durationSeconds
  if (!Number.isInteger(max) || max < 60 || max > MAX_MODE_SECONDS) fail('maxDurationSeconds')
  if (!Number.isInteger(duration) || duration < 60 || duration > max) fail('durationSeconds')
  if (!['report', 'enforce'].includes(config.contextEnforcement)) fail('contextEnforcement')
  if (config.retention !== 'host-managed' && !config.retention) fail('retention')
  if (
    config.retention !== 'host-managed' &&
    Object.keys(config.retention).some((key) => key !== 'days')
  )
    fail('retention')
  if (
    config.retention !== 'host-managed' &&
    (!Number.isSafeInteger(config.retention.days) ||
      config.retention.days < 1 ||
      config.retention.days > MAX_RETENTION_DAYS)
  )
    fail('retention.days')
  const reason = config.reason === undefined ? 'optional' : config.reason
  if (reason !== 'optional' && reason !== 'required') fail('reason')
  const bar = validateBarConfig(config.bar)
  return Object.freeze({
    ...(authority && {
      authority: Object.freeze({
        namespace: authority.namespace,
        guard: authority.guard,
        incarnation:
          typeof authority.incarnation === 'function'
            ? authority.incarnation.bind(authority)
            : authority.incarnation,
        inspectAccount: authority.inspectAccount.bind(authority),
        ...(authority.inspectAccountInTransaction
          ? {
              inspectAccountInTransaction: authority.inspectAccountInTransaction.bind(authority),
            }
          : {}),
      }),
    }),
    ...(permissions && {
      permissions: Object.freeze({
        canMasquerade: permissions.canMasquerade.bind(permissions),
        ...(permissions.canEdit ? { canEdit: permissions.canEdit.bind(permissions) } : {}),
        ...(permissions.canUseRequest
          ? { canUseRequest: permissions.canUseRequest.bind(permissions) }
          : {}),
      }),
    }),
    ...(isLogger(config.logger) ? { logger: config.logger } : {}),
    contextEnforcement: config.contextEnforcement,
    retention:
      typeof config.retention === 'object'
        ? Object.freeze({ days: config.retention.days })
        : config.retention,
    durationSeconds: duration,
    maxDurationSeconds: max,
    reason,
    ...(bar !== undefined ? { bar } : {}),
  })
}

const BAR_CONFIG_KEYS = new Set([
  'enabled',
  'position',
  'scope',
  'shadowDom',
  'stopUrl',
  'redirectAfterStop',
  'describeTarget',
  'source',
  'render',
])

/** Validate that a URL is a same-origin relative path without protocol-relative or backslash bypasses. */
export function isSafeRelativeUrl(value: unknown): value is string {
  if (
    !isBoundedString(value, 2048) ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\')
  )
    return false
  try {
    return new URL(value, 'https://masquerade.invalid').origin === 'https://masquerade.invalid'
  } catch {
    return false
  }
}

function validateBarConfig<User, Request>(
  bar: MasqueradeConfig<User, Request>['bar']
): MasqueradeConfig<User, Request>['bar'] {
  if (bar === undefined || typeof bar === 'boolean') return bar
  if (typeof bar !== 'object' || bar === null || Array.isArray(bar)) fail('bar')
  if (Object.keys(bar).some((key) => !BAR_CONFIG_KEYS.has(key))) fail('bar')
  if (bar.enabled !== undefined && typeof bar.enabled !== 'boolean') fail('bar.enabled')
  if (bar.position !== undefined && bar.position !== 'bottom' && bar.position !== 'top')
    fail('bar.position')
  if (bar.scope !== undefined && bar.scope !== 'authenticated' && bar.scope !== 'effective')
    fail('bar.scope')
  if (bar.shadowDom !== undefined && typeof bar.shadowDom !== 'boolean') fail('bar.shadowDom')
  if (bar.stopUrl !== undefined && !isSafeRelativeUrl(bar.stopUrl)) fail('bar.stopUrl')
  if (bar.redirectAfterStop !== undefined && !isSafeRelativeUrl(bar.redirectAfterStop))
    fail('bar.redirectAfterStop')
  if (bar.describeTarget !== undefined && typeof bar.describeTarget !== 'function')
    fail('bar.describeTarget')
  if (
    bar.source !== undefined &&
    (!isBoundedString(bar.source, 1024) || bar.source.trim().length === 0)
  )
    fail('bar.source')
  if (bar.render !== undefined && typeof bar.render !== 'function') fail('bar.render')
  if (bar.source !== undefined && bar.render !== undefined) fail('bar')
  return Object.freeze({
    ...(bar.enabled !== undefined ? { enabled: bar.enabled } : {}),
    ...(bar.position !== undefined ? { position: bar.position } : {}),
    ...(bar.scope !== undefined ? { scope: bar.scope } : {}),
    ...(bar.shadowDom !== undefined ? { shadowDom: bar.shadowDom } : {}),
    ...(bar.stopUrl !== undefined ? { stopUrl: bar.stopUrl } : {}),
    ...(bar.redirectAfterStop !== undefined ? { redirectAfterStop: bar.redirectAfterStop } : {}),
    ...(bar.describeTarget ? { describeTarget: bar.describeTarget.bind(bar) } : {}),
    ...(bar.source !== undefined ? { source: bar.source } : {}),
    ...(bar.render ? { render: bar.render.bind(bar) } : {}),
  })
}
