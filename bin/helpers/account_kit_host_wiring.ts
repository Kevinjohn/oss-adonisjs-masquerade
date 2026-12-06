import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const kitReleaseUrl =
  'https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.17.0/kevinjohn-adonisjs-account-kit-0.17.0.tgz'
export const kitReleaseSha256 = 'c36c9806b2e68af184cfd24d30c3844c7f840de30f476444b5aed41d8353e656'
export const admissionReleaseUrl =
  'https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/download/v0.10.0/kevinjohn-adonisjs-account-admission-0.10.0.tgz'
export const kitReleaseVersion = '0.17.0'
export const kitSourceRevision = 'bb9864169f417e6fb35066b3293470741024aa37'
export const kitCandidateRevision = 'a9405ec295f9375bdd28c70644a2abfab6c0794f'
export const kitCandidateSha256 = '5e40c864356268416909879277ee253ec736565433506b9dc4abc435f11aed07'

export function verifyKitCandidate(bytes: Uint8Array): { sha256: string; sourceRevision: string } {
  const suppliedRevision = process.env.ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION
  const suppliedSha256 = process.env.ACCOUNT_KIT_CANDIDATE_SHA256
  if (Boolean(suppliedRevision) !== Boolean(suppliedSha256))
    throw new Error(
      'Set ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION and ACCOUNT_KIT_CANDIDATE_SHA256 together'
    )
  const sourceRevision = suppliedRevision ?? kitCandidateRevision
  const expectedSha256 = (suppliedSha256 ?? kitCandidateSha256).toLowerCase()
  if (!/^[a-f\d]{40}$/i.test(sourceRevision))
    throw new Error('ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION must be a full Git revision')
  if (!/^[a-f\d]{64}$/i.test(expectedSha256))
    throw new Error('ACCOUNT_KIT_CANDIDATE_SHA256 must be a SHA-256 digest')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== expectedSha256)
    throw new Error(
      `Account Kit candidate SHA-256 mismatch: expected ${expectedSha256}, found ${sha256}`
    )
  return { sha256, sourceRevision }
}

export async function overlay(sourceDir: string, destinationDir: string): Promise<void> {
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    const from = join(sourceDir, entry.name)
    const to = join(destinationDir, entry.name)
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true })
      await overlay(from, to)
    } else if (entry.isFile()) await cp(from, to)
  }
}

export async function replace(path: string, oldText: string, newText: string): Promise<void> {
  const before = await readFile(path, 'utf8')
  if (!before.includes(oldText)) throw new Error(`Fixture seam changed: ${path}: ${oldText}`)
  await writeFile(path, before.replace(oldText, newText))
}

export async function rewriteManifest(
  app: string,
  versions: Record<string, string>,
  selectedProfile: string
): Promise<void> {
  const manifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  for (const [name, version] of Object.entries(versions))
    (name === 'typescript' ? manifest.devDependencies : manifest.dependencies)[name] = version
  if (selectedProfile === 'floor') manifest.dependencies['@adonisjs/vite'] = '6.0.1'
  manifest.dependencies['@kevinjohn/adonisjs-masquerade'] = 'file:./masquerade.tgz'
  manifest.dependencies['@kevinjohn/adonisjs-account-kit'] = 'file:./account-kit.tgz'
  manifest.dependencies['@kevinjohn/adonisjs-account-admission'] = admissionReleaseUrl
  await writeFile(join(app, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await writeFile(
    join(app, 'pnpm-workspace.yaml'),
    JSON.stringify({ overrides: versions, allowBuilds: manifest.allowScripts }, null, 2) + '\n'
  )
}

export async function wireRoutes(
  app: string,
  routesPatch?: { anchor: string; imports: string[] }
): Promise<void> {
  if (!routesPatch) return
  await replace(
    join(app, 'start/routes.ts'),
    routesPatch.anchor,
    [routesPatch.anchor, ...routesPatch.imports.map((path) => `import '${path}'`)].join('\n')
  )
  await replace(
    join(app, 'start/routes.ts'),
    "import '#start/token_control_routes'",
    "if (process.env.ACCOUNT_KIT_AUTH_STRATEGY === 'access_tokens') {\n  await import('#start/token_control_routes')\n}"
  )
}

export async function wireAuth(app: string): Promise<void> {
  await replace(
    join(app, 'config/auth.ts'),
    ': guards) as typeof guards,',
    ': { web: guards.web, web_effective: guards.web_effective, members: guards.members }) as unknown as typeof guards,'
  )
}

export async function wireSessionImports(app: string): Promise<void> {
  await replace(
    join(app, 'config/session.ts'),
    "import { defineConfig, stores } from '@adonisjs/session'",
    "import { defineConfig, stores } from '@adonisjs/session'\nimport { protectManagedSessionConfig } from '@kevinjohn/adonisjs-account-kit/http'"
  )
}

export async function wireSessionConfig(app: string): Promise<void> {
  await replace(
    join(app, 'config/session.ts'),
    'export default sessionConfig',
    "export default protectManagedSessionConfig(sessionConfig, {\n  verifyStore: (actual) => typeof actual === 'object' && actual !== null && actual.constructor.name === 'DatabaseStore',\n})"
  )
}

export async function wireKernel(app: string): Promise<void> {
  await replace(
    join(app, 'start/kernel.ts'),
    "  () => import('@adonisjs/auth/initialize_auth_middleware'),",
    "  () => import('@adonisjs/auth/initialize_auth_middleware'),\n  () => import('@kevinjohn/adonisjs-masquerade/account-kit/managed_blocker_middleware'),\n  () => import('#middleware/account_kit_admission_middleware'),"
  )
}

export async function wireShield(app: string): Promise<void> {
  await replace(
    join(app, 'config/shield.ts'),
    '(routeName && bearerRouteNames.has(routeName)) ||',
    "(routeName && bearerRouteNames.has(routeName)) ||\n        (process.env.ACCOUNT_KIT_AUTH_STRATEGY === 'access_tokens' &&\n          ((routeName && routeName.startsWith('accountKit.')) || routePath === '/account/password' || routePath?.startsWith('/account/sessions/'))) ||"
  )
}

export async function wireProviders(app: string): Promise<void> {
  await replace(
    join(app, 'adonisrc.ts'),
    "    () => import('@kevinjohn/adonisjs-masquerade/masquerade_provider'),",
    "    () => import('@kevinjohn/adonisjs-masquerade/masquerade_provider'),\n    () => import('@kevinjohn/adonisjs-masquerade/account-kit/provider'),"
  )
}
