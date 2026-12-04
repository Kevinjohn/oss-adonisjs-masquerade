import { defineConfig as defineAuthConfig } from '@adonisjs/auth'
import type { GuardConfigProvider, GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import { defineConfig } from '../../src/define_config.ts'
import { NativeAdapter } from '../../src/integration/native_adapter.ts'
import { MasqueradeCallbackRegistration } from '../../src/callback_registration.ts'
import { resolveRuntimeConfiguration } from '../../src/integration/runtime_builder.ts'
import { fixture } from './core.ts'

/** A raw guard config whose factories are never called at boot. */
export const rawGuardConfig = () => ({ resolver: async () => () => ({}) }) as never

/**
 * Resolve `guards` through Auth's own `defineConfig`, then run the Masquerade boot check with raw
 * adapters for `web` (session) and, when registered, `api` (access tokens).
 */
export async function bootEffectiveGuards(
  guards: Record<string, GuardConfigProvider<(ctx: HttpContext) => GuardContract<unknown>>>,
  defaultGuard: string
) {
  const f = fixture()
  const authority = f.config.authority
  const authenticateActor = async () => f.users.get('a')!
  const web = { authority, driverName: 'session', authenticateActor }
  const api = { authority, guard: 'api', driverName: 'access_tokens', authenticateActor }
  const native = { ...web, adapters: 'api' in guards ? { web, api } : { web } }
  let auth: unknown
  const app = {
    config: { get: () => defineConfig(f.config) },
    container: {
      make: async (name: unknown) =>
        name === NativeAdapter
          ? native
          : name === MasqueradeCallbackRegistration
            ? new MasqueradeCallbackRegistration()
            : auth,
    },
  }
  const resolved = await defineAuthConfig({ default: defaultGuard, guards } as never).resolver(
    app as never
  )
  auth = { defaultGuard, config: resolved }
  return resolveRuntimeConfiguration(app as never)
}
