import { test } from '@japa/runner'
import { packedFiles } from './helpers/packed_files.ts'

const rootFiles = [
  'package.json',
  'README.md',
  'README-AGENTS.md',
  'LICENSE.md',
  'CHANGELOG.md',
  'SECURITY.md',
]

if (process.env.TEST_BUILT_EXPORTS === '1') {
  test('packs only build output and the root release documents', ({ assert }) => {
    const files = packedFiles()
    const unexpected = files.filter(
      (path) =>
        !rootFiles.includes(path) &&
        !(path.startsWith('build/') && !/^build\/(bin|tests)\//.test(path))
    )
    assert.deepEqual(unexpected, [])
    for (const path of rootFiles) assert.include(files, path)
    assert.include(files, 'build/index.js')
    assert.include(files, 'build/stubs/make/migration/create_masquerade_modes.stub')
    assert.include(files, 'build/stubs/make/migration/create_masquerade_events.stub')
  })

  test('built routes command does not export inspectRouteCoverage', async ({ assert }) => {
    const routesCommandPath = new URL('../build/commands/routes.js', import.meta.url).href
    const routesCommand = (await import(routesCommandPath)) as Record<string, unknown>
    assert.isFunction(routesCommand.default)
    assert.notProperty(routesCommand, 'inspectRouteCoverage')
  })
}
