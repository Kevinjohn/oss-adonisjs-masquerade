/** Server-side account masquerade core. SQL and framework adapters are separate subpaths. */
export * from './src/types.ts'
export * as errors from './src/errors.ts'
export { defineConfig } from './src/define_config.ts'
export { createMasqueradeService } from './src/service.ts'
export { MasqueradeCallbackRegistration } from './src/callback_registration.ts'
export { MasqueradeRuntime } from './src/integration/runtime.ts'
export { configure } from './configure.ts'
export { stubsRoot } from './stubs/main.ts'
