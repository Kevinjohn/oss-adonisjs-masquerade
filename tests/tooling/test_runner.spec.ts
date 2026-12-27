import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from '@japa/runner'
import { repoRoot } from '../helpers/tracked_markdown.ts'

test('the test runner fails when its filters select no tests', ({ assert }) => {
  const result = spawnSync(
    process.execPath,
    ['--import=@poppinss/ts-exec', 'bin/test.ts', '--files=no_such_file.spec.ts'],
    { cwd: repoRoot, encoding: 'utf8' }
  )
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.include(result.stderr, 'No tests executed')
}).timeout(30_000)

test('a mixed pass and skip selection fails', async ({ assert, cleanup }) => {
  const directory = await mkdtemp(join(repoRoot, 'tests/tooling/runner-probe-'))
  cleanup(() => rm(directory, { recursive: true, force: true }))
  const fixture = join(directory, 'mixed-runner-probe.spec.ts')
  await writeFile(
    fixture,
    [
      "import { test } from '@japa/runner'",
      "test('passing probe', () => {})",
      "test('skipped probe', () => {}).skip()",
    ].join('\n')
  )
  const result = spawnSync(
    process.execPath,
    ['--import=@poppinss/ts-exec', 'bin/test.ts', `--files=${relative(repoRoot, fixture)}`],
    { cwd: repoRoot, encoding: 'utf8' }
  )
  const output = result.stdout + result.stderr
  assert.equal(result.status, 1, output)
  assert.include(output, '1 passed')
  assert.include(output, 'Unexpected test results: 1 skipped, 0 todo')
}).timeout(30_000)
