import { test } from '@japa/runner'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureKitArtifact } from '../bin/helpers/account_kit_demo_artifact.ts'

test('rejects a corrupt cached pinned artifact without changing it', async ({ assert }) => {
  const directory = await mkdtemp(join(tmpdir(), 'account-kit-artifact-'))
  const artifact = join(directory, 'account-kit-0.16.0.tgz')
  try {
    await writeFile(artifact, 'wrong artifact')
    await assert.rejects(() => ensureKitArtifact(artifact), /SHA-256 mismatch/)
    assert.equal(await readFile(artifact, 'utf8'), 'wrong artifact')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('replaces a cached candidate with the pinned release on the next release run', async ({
  assert,
  cleanup,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'account-kit-artifact-'))
  const artifact = join(directory, 'account-kit-0.16.0.tgz')
  const candidate = join(directory, 'candidate.tgz')
  const saved = { ...process.env }
  const fetchBefore = globalThis.fetch
  cleanup(async () => {
    process.env = saved
    globalThis.fetch = fetchBefore
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(candidate, 'candidate artifact')
  process.env.ACCOUNT_KIT_CANDIDATE_ARTIFACT = candidate
  process.env.ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION = 'a'.repeat(40)
  process.env.ACCOUNT_KIT_CANDIDATE_SHA256 = createHash('sha256')
    .update('candidate artifact')
    .digest('hex')
  await ensureKitArtifact(artifact)
  assert.equal(await readFile(artifact, 'utf8'), 'candidate artifact')

  delete process.env.ACCOUNT_KIT_CANDIDATE_ARTIFACT
  delete process.env.ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION
  delete process.env.ACCOUNT_KIT_CANDIDATE_SHA256
  globalThis.fetch = async () => new Response('missing', { status: 503 })
  await assert.rejects(() => ensureKitArtifact(artifact), /download failed with HTTP 503/)
})
