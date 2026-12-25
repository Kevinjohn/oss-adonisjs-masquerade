import { test } from '@japa/runner'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { type KitRelease, kitReleaseUrl } from '../../bin/helpers/account_kit_bump.ts'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../../bin/bump_account_kit.ts', import.meta.url))
const loader = fileURLToPath(import.meta.resolve('@poppinss/ts-exec'))

function release(version: string, revision: string): KitRelease {
  const bytes = Buffer.from(`archive ${version}`)
  return {
    version,
    url: kitReleaseUrl(version),
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    revision,
  }
}
const current = release('0.3.3', 'a'.repeat(40))
const target = release('0.3.4', 'b'.repeat(40))

/** The tracked files of a checkout that records every fact of `kit`. */
function checkout(kit: KitRelease): Record<string, string> {
  const name = '@kevinjohn/adonisjs-account-kit'
  return {
    'package.json': `${JSON.stringify({ version: '0.1.8', devDependencies: { [name]: kit.url }, peerDependencies: { [name]: kit.version } }, null, 2)}\n`,
    'pnpm-lock.yaml': `packages:\n\n  '${name}@${kit.url}':\n    resolution: {integrity: ${kit.integrity}, tarball: ${kit.url}}\n    version: ${kit.version}\n`,
    'README.md': `Account Kit ${kit.version}.\n`,
    'bin/helpers/account_kit_host_wiring.ts': `export const kitReleaseSha256 = '${kit.sha256}'\nexport const kitSourceRevision = '${kit.revision}'\n`,
    'tests/launcher.spec.ts': `const kitSha = '${kit.sha256}'\nassert.match(source, /v${kit.version.replaceAll('.', '\\.')}/)\n`,
  }
}

test.group('Account Kit bump command', (group) => {
  let root = ''
  group.each.setup(async () => {
    root = await mkdtemp(join(tmpdir(), 'masquerade_kit_bump_'))
    return () => rm(root, { recursive: true, force: true })
  })

  async function write(files: Record<string, string>) {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), body)
    }
  }

  async function read(): Promise<Record<string, string>> {
    const paths = Object.keys(checkout(current))
    return Object.fromEntries(
      await Promise.all(
        paths.map(async (path) => [path, await readFile(join(root, path), 'utf8')] as const)
      )
    )
  }

  /** Creates the checkout and returns a runner whose GitHub knows only the `published` releases. */
  async function prepare() {
    await run('git', ['init', '-q', root])
    await write(checkout(current))
    await run('git', ['add', '.'], { cwd: root })
    const { stdout: realGit } = await run('sh', ['-c', 'command -v git'])
    await write({
      'shim/git': `#!/bin/sh\nif [ "$1" = ls-remote ]; then\n  case "$*" in *0.3.3*) printf '${current.revision}\\trefs/tags/v0.3.3\\n';; *) printf '${target.revision}\\trefs/tags/v0.3.4\\n';; esac\n  exit 0\nfi\nexec ${realGit.trim()} "$@"\n`,
      'preload.cjs': `globalThis.fetch = async (url) => {\n  const version = process.env.KIT_PUBLISHED.split(',').find((entry) => url.includes('v' + entry + '/'))\n  return version ? new Response('archive ' + version) : new Response('', { status: 404 })\n}\n`,
    })
    await chmod(join(root, 'shim/git'), 0o755)
    return (published: string) =>
      run(
        process.execPath,
        ['--import', loader, '--require', join(root, 'preload.cjs'), script, target.version],
        {
          cwd: root,
          env: {
            ...process.env,
            PATH: `${join(root, 'shim')}:${process.env.PATH}`,
            TS_EXEC_PWD: fileURLToPath(new URL('../..', import.meta.url)),
            KIT_PUBLISHED: published,
          },
        }
      )
  }

  test('moves to a published release in one run', async ({ assert }) => {
    const bump = await prepare()
    await bump('0.3.3,0.3.4')
    assert.deepEqual(await read(), checkout(target))
    const again = await bump('0.3.3,0.3.4')
    assert.include(again.stdout, 'Already on Account Kit 0.3.4.')
  })

  test('sets the version before publication and the archive facts after it', async ({ assert }) => {
    const bump = await prepare()
    const first = await bump('0.3.3')
    assert.include(first.stdout, '0.3.4 is not published yet')
    const pending = checkout({ ...current, version: target.version, url: target.url })
    assert.deepEqual(await read(), pending)

    await assert.rejects(() => bump('0.3.3'), /Account Kit 0\.3\.4 is not published yet/)
    assert.deepEqual(await read(), pending)

    const second = await bump('0.3.3,0.3.4')
    assert.include(second.stdout, target.sha256)
    assert.notInclude(second.stdout, 'Still naming')
    assert.deepEqual(await read(), checkout(target))
  })
})
