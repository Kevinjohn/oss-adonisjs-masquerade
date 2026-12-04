import type { ApplicationService } from '@adonisjs/core/types'
import { completeConfig, validateConfig } from '../../src/define_config.ts'
import { createRuntime } from '../../src/integration/runtime_builder.ts'
import type { RuntimeConfiguration } from '../../src/integration/runtime_builder.ts'
import type { MasqueradeConfig, NativeRuntimeAdapter } from '../../src/types.ts'

/**
 * Build the package runtime, which opens the store, and bind it as the provider's `ready()` does
 * before a `startApp` command runs. Request authentication is not wired.
 */
export async function bindBootedRuntime<User, Request extends object>(
  app: ApplicationService,
  config: MasqueradeConfig<User, Request>
): Promise<void> {
  const complete = completeConfig(
    validateConfig(config)
  ) as unknown as RuntimeConfiguration['config']
  const native: NativeRuntimeAdapter = {
    authority: complete.authority,
    authenticateActor: async () => {
      throw new Error('Operator commands never authenticate a request')
    },
  }
  const wiring: RuntimeConfiguration = {
    config: complete,
    native,
    effectiveGuardName: 'web_effective',
    effectiveGuardNames: ['web_effective'],
    effectiveRawGuards: { web_effective: complete.authority.guard },
    effectiveDrivers: { web_effective: 'session' },
    registeredRawGuardNames: [complete.authority.guard],
    rawAdapters: { [complete.authority.guard]: native },
  }
  app.container.bindValue('masquerade.runtime', await createRuntime(app, wiring))
}
