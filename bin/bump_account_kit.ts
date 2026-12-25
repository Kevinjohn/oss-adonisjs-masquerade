/**
 * Moves this repository to another Account Kit release: `pnpm bump:account-kit 0.3.5`.
 *
 * It downloads the current and target release tarballs, then rewrites every tracked reference:
 * release URLs and tarball names, the exact peer pin, lockfile integrity and versions, the release
 * SHA-256 and source commit, and version mentions in code and docs. `CHANGELOG.md` and the
 * requirement ledger's pin history stay as written; the script lists the lines that still name the
 * old version so they can be updated by hand. It also lists guide and README lines that name any
 * other Account Kit release, which a plain version rewrite cannot reach.
 *
 * Run it twice when the target is not published yet, as in a coordinated release. The first run
 * writes the version and URL. The second, after publication, writes the checksum, integrity and
 * source commit.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import {
  type KitRelease,
  kitPackage,
  kitReleaseUrl,
  kitRepository,
  isKitVersionedDoc,
  recordedRelease,
  rewriteFor,
  staleKitVersions,
  unpublishedRelease,
} from './helpers/account_kit_bump.ts'

const run = promisify(execFile)

async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

/** Reads a published release, or returns `undefined` when it does not exist yet. */
async function fetchRelease(version: string): Promise<KitRelease | undefined> {
  const url = kitReleaseUrl(version)
  const response = await fetch(url)
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`Cannot download ${url}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())

  const refs = await git([
    'ls-remote',
    kitRepository,
    `refs/tags/v${version}`,
    `refs/tags/v${version}^{}`,
  ])
  const lines = refs.trim().split('\n').filter(Boolean)
  const line = lines.find((entry) => entry.endsWith('^{}')) ?? lines[0]
  if (!line) throw new Error(`Account Kit has no tag v${version}`)

  return {
    version,
    url,
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    revision: line.split('\t')[0],
  }
}

const target = process.argv[2]
if (!target || !/^\d+\.\d+\.\d+$/.test(target)) {
  console.error('Usage: pnpm bump:account-kit <version>')
  process.exit(1)
}

const topLevel = await git(['rev-parse', '--show-toplevel'])
const root = topLevel.trim()
/** Lists the guide and README lines that name an Account Kit release other than `version`. */
async function otherKitReleases(version: string): Promise<string[]> {
  const found: string[] = []
  const files = await git(['ls-files', '-z'], root)
  const paths = files.split('\0').filter(isKitVersionedDoc)
  for (const path of paths) {
    const text = await readFile(join(root, path), 'utf8').catch(() => '')
    for (const stale of staleKitVersions(text, version)) {
      found.push(`${path}:${stale.line}: Account Kit ${stale.version}`)
    }
  }
  return found
}

const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const peer: unknown = manifest.peerDependencies?.[kitPackage]
if (typeof peer !== 'string' || !/^\d+\.\d+\.\d+$/.test(peer)) {
  console.error(`package.json does not declare ${kitPackage} as an exact peer version.`)
  process.exit(1)
}
const current = peer
if (current !== target && (manifest.version === current || manifest.version === target)) {
  console.error(
    `This package's own version ${manifest.version} matches an Account Kit version; rewrite by hand.`
  )
  // A hand rewrite gets the same list of user-facing lines that an automatic one would.
  const lines = await otherKitReleases(target)
  if (lines.length) {
    console.error(`\nUser-facing lines naming an Account Kit release other than ${target}:`)
    console.error(lines.join('\n'))
  }
  process.exit(1)
}

const published = await fetchRelease(target)
const from =
  current === target
    ? recordedRelease(
        target,
        await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'),
        await readFile(join(root, 'bin/helpers/account_kit_host_wiring.ts'), 'utf8')
      )
    : await fetchRelease(current)
if (!from) throw new Error(`Account Kit ${current} is not published.`)
if (current === target && !published) {
  console.error(`Account Kit ${target} is not published yet. Run this again once it is.`)
  process.exit(1)
}
const to = published ?? unpublishedRelease(from, target)
if (isDeepStrictEqual(from, to)) {
  console.log(`Already on Account Kit ${target}.`)
  process.exit(0)
}

const changed: string[] = []
const tracked = await git(['ls-files', '-z'], root)
for (const path of tracked.split('\0').filter(Boolean)) {
  const rewrite = rewriteFor(path)
  if (!rewrite) continue
  const file = join(root, path)
  const bytes = await readFile(file).catch(() => undefined)
  if (!bytes || bytes.includes(0)) continue
  const text = bytes.toString('utf8')
  const next = rewrite(text, from, to)
  if (next !== text) {
    await writeFile(file, next)
    changed.push(path)
  }
}

console.log(`Account Kit ${from.version} -> ${to.version}`)
if (published) {
  console.log(`  SHA-256  ${to.sha256}`)
  console.log(`  commit   ${to.revision}`)
} else {
  console.log(
    `  ${to.version} is not published yet, so its checksum, integrity and commit are not set.`
  )
  console.log(`  Run pnpm bump:account-kit ${to.version} again once it is published.`)
}
console.log(`Rewrote ${changed.length} files.`)

const oldVersion = `(^|[^0-9.])${from.version.replaceAll('.', '\\.')}([^0-9]|$)`
const leftovers =
  from.version === to.version
    ? ''
    : await git(
        [
          'grep',
          '-n',
          '-E',
          oldVersion,
          '--',
          '.',
          ':(exclude,glob)**/CHANGELOG.md',
          ':(exclude,glob)**/pnpm-lock.yaml',
        ],
        root
      ).catch(() => '')
if (leftovers) {
  console.log(`\nStill naming ${from.version} (update by hand where it is not history):`)
  console.log(leftovers.trimEnd())
}
const otherReleases = await otherKitReleases(to.version)
if (otherReleases.length) {
  console.log(`\nUser-facing lines naming an Account Kit release other than ${to.version}:`)
  console.log(otherReleases.join('\n'))
}
console.log('\nAdd the changelog entry and any pin history notes, then run pnpm check.')
