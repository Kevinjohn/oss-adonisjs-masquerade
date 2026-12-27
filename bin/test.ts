import { assert } from '@japa/assert'
import { expectTypeOf } from '@japa/expect-type'
import { fileSystem } from '@japa/file-system'
import { configure, processCLIArgs, run } from '@japa/runner'

processCLIArgs(process.argv.splice(2))

configure({
  filters: {
    tags: [
      process.env.DB_CLIENT === 'pg' ? '!@sqlite' : '!@pg',
      ...(process.env.TEST_BUILT_EXPORTS === '1' ? [] : ['!@built']),
    ],
  },
  files: ['tests/**/*.spec.ts'],
  // V8 coverage instrumentation slows the setup specs past Japa's 2s default.
  timeout: process.env.NODE_V8_COVERAGE ? 10_000 : undefined,
  plugins: [assert(), expectTypeOf(), fileSystem()],
  // Japa exits 0 when its filters select nothing; a gate that ran no tests checked nothing.
  teardown: [
    (runner) => {
      const { passed, failed, regression, skipped, todo } = runner.getSummary().aggregates
      const executed = passed + failed + regression
      if (executed === 0) {
        console.error('No tests executed: check the --files, --tests and --groups filters')
        process.exitCode = 1
      }
      if (skipped > 0 || todo > 0) {
        console.error(`Unexpected test results: ${skipped} skipped, ${todo} todo`)
        process.exitCode = 1
      }
    },
  ],
})

run()
