import type { MasqueradingOptions, MasqueradeApiClientOptions, MasqueradeTarget } from '../types.ts'
import { ApiClient, ApiRequest } from '@japa/api-client'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import type { ApiResponse } from '@japa/api-client'
import type { PluginFn } from '@japa/runner/types'

const CONTEXT_HEADER = 'X-Masquerade-Context'
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

interface MasqueradingData {
  targetId: string
  options: MasqueradingOptions
}

declare module '@japa/api-client' {
  interface ApiRequest {
    masqueradingData?: MasqueradingData
    /**
     * Start a real mode for the `loginAs` actor through the host's control routes before this
     * request, send the current context token on unsafe methods, and stop the mode afterwards.
     *
     * @example
     * ```ts
     * const response = await request
     *   .loginAs(operator)
     *   .masquerading('customer-42', { reason: 'Support ticket 42' })
     * ```
     */
    masquerading(target: MasqueradeTarget, options?: MasqueradingOptions): this
  }
}

/**
 * Japa API client plugin adding `request.masquerading(target, options)`.
 *
 * @example
 * ```ts
 * import { masqueradeApiClient } from '@kevinjohn/adonisjs-masquerade/plugins/api_client'
 * import { apiClient } from '@japa/api-client'
 * import { authApiClient } from '@adonisjs/auth/plugins/api_client'
 * import app from '@adonisjs/core/services/app'
 *
 * export const plugins = [
 *   apiClient(),
 *   authApiClient(app),
 *   masqueradeApiClient({ prefix: '/support/modes' }),
 * ]
 * ```
 */
export function masqueradeApiClient(pluginOptions: MasqueradeApiClientOptions = {}): PluginFn {
  return function () {
    ApiRequest.macro(
      'masquerading',
      function (this: ApiRequest, target: MasqueradeTarget, options: MasqueradingOptions = {}) {
        this.masqueradingData = { targetId: targetId(target), options }
        return this
      }
    )

    ApiClient.setup(async (request) => {
      const data = request.masqueradingData
      if (!data) return
      const authData = (request as { authData?: unknown }).authData
      if (!authData)
        throw new InvalidArgumentsException('masquerading() requires loginAs() on the same request')
      const prefix = data.options.prefix ?? pluginOptions.prefix ?? '/masquerade'
      const control = (method: 'GET' | 'POST', path: string) => {
        const nested = new ApiClient(request.config.baseUrl).request(`${prefix}${path}`, method)
        Object.assign(nested, { authData })
        nested.header('Accept', 'application/json')
        const csrf = (nested as { withCsrfToken?: () => unknown }).withCsrfToken
        if (method === 'POST' && typeof csrf === 'function') csrf.call(nested)
        return nested
      }

      const idle = await expectMode(await control('GET', ''), 'status')
      if (idle.isMasquerading)
        throw new RuntimeException('masquerading() requires an idle operator before start')
      const { access, reason, durationSeconds } = data.options
      const started = await expectMode(
        await control('POST', '/start')
          .header(CONTEXT_HEADER, idle.contextToken)
          .json({
            targetId: data.targetId,
            ...(access === undefined ? {} : { access }),
            ...(reason === undefined ? {} : { reason }),
            ...(durationSeconds === undefined ? {} : { durationSeconds }),
          }),
        'start',
        true
      )
      // A token the test set itself is what it means to send, such as a stale one.
      const explicit = (request.request as { get(field: string): unknown }).get(CONTEXT_HEADER)
      if (!SAFE_METHODS.has(request.config.method.toUpperCase()) && explicit === undefined)
        request.header(CONTEXT_HEADER, started.contextToken)

      return async () => {
        const status = await control('GET', '')
        assertCleanupCredential(status)
        const current = await expectMode(status, 'status')
        if (!current.isMasquerading || current.contextToken !== started.contextToken) return
        const stopped = await control('POST', '/stop')
          .header(CONTEXT_HEADER, started.contextToken)
          .json({})
        assertCleanupCredential(stopped)
        await expectMode(stopped, 'stop', false)
      }
    })
  }
}

function assertCleanupCredential(response: ApiResponse): void {
  if (response.status() === 401)
    throw new RuntimeException(
      'masquerading() could not verify cleanup: the operator credential returned 401'
    )
}

function targetId(target: MasqueradeTarget): string {
  const id = typeof target === 'object' && target !== null ? target.id : target
  if (typeof id === 'number' && !Number.isSafeInteger(id))
    throw new InvalidArgumentsException('masquerading() requires a target with an id')
  if (!['string', 'number', 'bigint'].includes(typeof id) || String(id) === '')
    throw new InvalidArgumentsException('masquerading() requires a target with an id')
  return String(id)
}

async function expectMode(
  response: ApiResponse,
  control: string,
  expectedState?: boolean
): Promise<{ isMasquerading: boolean; contextToken: string }> {
  const body = response.body() as { isMasquerading?: unknown; contextToken?: unknown } | undefined
  if (
    response.status() !== 200 ||
    typeof body?.isMasquerading !== 'boolean' ||
    typeof body.contextToken !== 'string' ||
    (expectedState !== undefined && body.isMasquerading !== expectedState)
  )
    throw new RuntimeException(
      `masquerading() ${control} control returned ${response.status()}: ${JSON.stringify(body)}`
    )
  return { isMasquerading: body.isMasquerading, contextToken: body.contextToken }
}
