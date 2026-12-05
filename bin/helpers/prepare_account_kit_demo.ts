import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  overlay,
  wireAuth,
  wireKernel,
  wireProviders,
  wireSessionConfig,
  wireSessionImports,
  wireShield,
} from './account_kit_host_wiring.ts'
import { ensureKitArtifact } from './account_kit_demo_artifact.ts'
import { childDemoEnv, readDemoEnv } from './account_kit_demo_environment.ts'
import { formatDemoSources, snapshotDemoMigrations } from './account_kit_demo_format.ts'
import { runDemoCommand } from './account_kit_demo_process.ts'
import {
  copyNativeDemo,
  rewriteDemoManifest,
  validateDemoWorkspace,
  writeDemoRecipe,
} from './account_kit_demo_workspace.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const native = join(root, 'examples/native-session')
const demo = join(root, 'examples/account_kit_demo')

export interface PreparedAccountKitDemo {
  workspace: string
  app: string
  env: NodeJS.ProcessEnv
  port: number
  url: string
}

function assertNode24(): void {
  if (Number(process.versions.node.split('.')[0]) !== 24)
    throw new Error(`The Account Kit demo requires Node.js 24; found ${process.versions.node}`)
}

export async function prepare(
  workspacePath: string,
  options: { port: number; signal?: AbortSignal }
): Promise<PreparedAccountKitDemo> {
  assertNode24()
  const { port, signal } = options
  const workspace = await validateDemoWorkspace(workspacePath)
  const app = join(workspace, 'app')
  const envFile = join(app, '.env')
  const template = join(demo, '.env.example')
  const existingEnv = await readDemoEnv(envFile)
  const prospective = existingEnv ?? (await readDemoEnv(template))
  if (!prospective) throw new Error(`Account Kit demo environment template is missing: ${template}`)
  if (!existingEnv) {
    prospective.PORT = String(port)
    prospective.APP_URL = `http://127.0.0.1:${port}`
  }
  const runnerEnv = { ...process.env }
  delete runnerEnv.ACCOUNT_KIT_CANDIDATE_ARTIFACT
  delete runnerEnv.ACCOUNT_KIT_CANDIDATE_SOURCE_REVISION
  delete runnerEnv.ACCOUNT_KIT_CANDIDATE_SHA256
  const childEnv = childDemoEnv(prospective, runnerEnv, port)
  signal?.throwIfAborted()
  await mkdir(workspace, { recursive: true })
  await runDemoCommand('pnpm', ['build'], root, childEnv, signal)
  await runDemoCommand(
    'pnpm',
    ['pack', '--out', join(workspace, 'masquerade.tgz')],
    root,
    childEnv,
    signal
  )
  await ensureKitArtifact(join(workspace, 'account-kit-0.16.0.tgz'), signal)
  signal?.throwIfAborted()
  await copyNativeDemo(native, app)
  await overlay(demo, app)
  await mkdir(join(app, 'tmp'), { recursive: true })
  if (!existsSync(join(app, 'pnpm-lock.yaml')))
    await copyFile(join(native, 'pnpm-lock.yaml'), join(app, 'pnpm-lock.yaml'))
  await rewriteDemoManifest(app)
  await wireAuth(app)
  await wireSessionImports(app)
  await wireSessionConfig(app)
  await wireKernel(app)
  await wireShield(app)
  await wireProviders(app)
  if (!existsSync(envFile)) {
    const source = await readFile(join(app, '.env.example'), 'utf8')
    await writeFile(
      envFile,
      source
        .replace(/^PORT=.*$/m, `PORT=${port}`)
        .replace(/^APP_URL=.*$/m, `APP_URL=http://127.0.0.1:${port}`)
    )
  }
  Object.assign(childEnv, childDemoEnv((await readDemoEnv(envFile))!, runnerEnv, port))
  await runDemoCommand('pnpm', ['install', '--no-frozen-lockfile'], app, childEnv, signal)
  const fileEnv = (await readDemoEnv(envFile))!
  if (!fileEnv.APP_KEY || fileEnv.APP_KEY === 'replace_me_with_node_ace_generate_key') {
    await runDemoCommand(process.execPath, ['ace.js', 'generate:key'], app, childEnv, signal)
  }
  Object.assign(childEnv, childDemoEnv((await readDemoEnv(envFile))!, runnerEnv, port))
  const existingMigrations = await snapshotDemoMigrations(app)
  await runDemoCommand(
    process.execPath,
    [
      'ace.js',
      'configure',
      '@kevinjohn/adonisjs-account-kit',
      '--users-table=users',
      '--user-id-type=integer',
      '--migration-directory=database/migrations',
    ],
    app,
    childEnv,
    signal
  )
  await runDemoCommand(
    process.execPath,
    [
      'ace.js',
      'configure',
      '@kevinjohn/adonisjs-account-admission',
      '--users-table=users',
      '--user-id-type=integer',
      '--migration-directory=database/migrations',
    ],
    app,
    childEnv,
    signal
  )
  await formatDemoSources(app, childEnv, existingMigrations, signal)
  signal?.throwIfAborted()
  await writeDemoRecipe(workspace, port)
  return { workspace, app, env: childEnv, port, url: childEnv.APP_URL! }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const workspace = process.argv
    .find((arg) => arg.startsWith('--workspace='))
    ?.slice('--workspace='.length)
  const port = Number(
    process.argv.find((arg) => arg.startsWith('--port='))?.slice('--port='.length)
  )
  if (!workspace) throw new Error('Expected --workspace=<directory>')
  await prepare(workspace, { port })
}
