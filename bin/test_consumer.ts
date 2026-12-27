import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { consumerArtifact } from './helpers/consumer_artifact.ts'
import { ConsumerCommandError, ConsumerProcessRunner } from './helpers/consumer_process.ts'
import { selectRegistryVersion } from './helpers/registry_version.ts'
import { verifyConsumerEventTypes } from './helpers/consumer_event_types.ts'
import {
  readSuiteInputs,
  suiteDependencies,
  suiteOverrides,
  suiteRuntimeClosure,
  verifyInstalledArchive,
  verifyOriginalPins,
} from './helpers/consumer_suite_archives.ts'
import {
  issueNativePgLease,
  nativePgTarget,
  revokeNativePgLease,
  withoutNativePgTestTargets,
} from './helpers/native_pg_lease.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...values] = arg.replace(/^--/, '').split('=')
    return [key, values.join('=')]
  })
)
const profile = args.get('profile') ?? 'all'
const database = args.get('database') ?? 'all'
if (!['all', 'floor', 'latest'].includes(profile) || !['all', 'sqlite', 'pg'].includes(database))
  throw new Error('Use --profile=floor|latest|all --database=sqlite|pg|all')
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Use Node 24')
const suite = await readSuiteInputs(
  process.env,
  '@kevinjohn/adonisjs-masquerade',
  'oss-adonisjs-masquerade'
)
if (suite && (profile === 'all' || database === 'all'))
  throw new Error('Suite archive runs need one --profile and one --database')
const runtimeArchives = suite ? await suiteRuntimeClosure(suite.archives, suite.candidate) : []
const artifact = suite?.candidate.path ?? consumerArtifact(root, args.get('package'))
const digest = createHash('sha256')
  .update(await readFile(artifact))
  .digest('hex')
const directory = join(
  root,
  'tmp',
  'consumers',
  `${digest.slice(0, 12)}_${randomUUID().slice(0, 8)}`
)
await mkdir(directory, { recursive: true })
const processRunner = new ConsumerProcessRunner(directory)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => processRunner.interrupt(signal))
}
const floor = {
  '@adonisjs/core': '7.0.0',
  '@adonisjs/auth': '10.0.0',
  '@adonisjs/bouncer': '4.0.0',
  '@adonisjs/lucid': '22.4.2',
  '@adonisjs/session': '8.1.0',
  '@adonisjs/assembler': '8.0.0',
  'typescript': '5.9.3',
}
const packedManifest = JSON.parse(
  execFileSync('tar', ['-xOf', artifact, 'package/package.json'], { encoding: 'utf8' })
)
const ranges: Record<string, string> = packedManifest.peerDependencies
for (const [name, version] of Object.entries(floor)) {
  const declaredFloor = ranges[name]?.match(/\d+\.\d+\.\d+/)?.[0]
  if (declaredFloor !== version)
    throw new Error(`Floor selection mismatch for ${name}: ${version} vs declared ${declaredFloor}`)
}
const results: unknown[] = []
let ownsPostgres = false
const baseEnv = withoutNativePgTestTargets({
  ...process.env,
  NODE_ENV: 'test',
  TZ: 'UTC',
  HOST: '127.0.0.1',
  PORT: '3333',
  APP_URL: 'http://127.0.0.1:3333',
  APP_KEY: 'consumer_fixture_key_01234567890123456789',
  LOG_LEVEL: 'error',
  SESSION_DRIVER: 'memory',
  LIMITER_STORE: 'memory',
  DB_CLIENT: 'sqlite',
  FORCE_COLOR: '0',
  NO_COLOR: '1',
})

async function verifyConfigure(app: string, profileName: string): Promise<void> {
  const check = join(app, 'configure-check')
  await mkdir(check, { recursive: true })
  for (const name of ['app', 'config', 'database', 'providers', 'start'])
    await cp(join(app, name), join(check, name), { recursive: true })
  await mkdir(join(check, 'bin'), { recursive: true })
  await cp(join(app, 'bin/console.ts'), join(check, 'bin/console.ts'))
  await mkdir(join(check, 'start'), { recursive: true })
  await cp(join(app, 'start/env.ts'), join(check, 'start/env.ts'))
  await cp(join(app, 'tsconfig.json'), join(check, 'tsconfig.json'))
  const manifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  await writeFile(
    join(check, 'package.json'),
    JSON.stringify({ name: 'packed-configure-check', type: 'module', imports: manifest.imports })
  )
  await cp(join(app, 'ace.js'), join(check, 'ace.js'))
  for (const name of ['config/masquerade.ts', 'providers/masquerade_native_provider.ts'])
    await rm(join(check, name), { force: true })
  const migrationRoot = join(check, 'database/migrations')
  for (const name of await readdir(migrationRoot))
    if (/_create_masquerade_(modes|events)\.ts$/.test(name)) await rm(join(migrationRoot, name))
  await cp(join(app, 'adonisrc.ts'), join(check, 'adonisrc.ts'))
  try {
    await run(
      app,
      [
        'exec',
        'node',
        join(check, 'ace.js'),
        'configure',
        '@kevinjohn/adonisjs-masquerade',
        '--namespace=consumer_check',
        '--guard=web',
      ],
      `${profileName}_configure`
    )
    const config = await readFile(join(check, 'config/masquerade.ts'), 'utf8')
    if (!config.includes('consumer_check') || !config.includes('report'))
      throw new Error('Packed configure output omitted requested namespace or migration mode')
    for (const file of [
      'app/services/masquerade_user_provider.ts',
      'providers/masquerade_native_provider.ts',
    ])
      await readFile(join(check, file), 'utf8')
    const migrations = await readdir(migrationRoot)
    if (
      ['modes', 'events'].some(
        (table) =>
          migrations.filter((name) => name.endsWith(`_create_masquerade_${table}.ts`)).length !== 1
      )
    )
      throw new Error('Packed configure did not generate exactly one migration per table')
    await run(
      app,
      ['typecheck', '--project', join(check, 'tsconfig.json')],
      `${profileName}_configure_typecheck`
    )
  } finally {
    await rm(check, { recursive: true, force: true })
  }
}

const rootProbe = `import { registerHooks } from 'node:module'; import { access } from 'node:fs/promises'; import { join } from 'node:path'; registerHooks({resolve(specifier, context, next) { if (['@adonisjs/lucid', '@adonisjs/assembler', '@adonisjs/bouncer', '@adonisjs/session', '@japa/api-client'].some((name) => specifier === name || specifier.startsWith(name + '/')) || /account.?kit/i.test(specifier)) throw new Error('optional runtime import: '+specifier); return next(specifier, context) }}); const api = await import('@kevinjohn/adonisjs-masquerade'); for (const name of ['defineConfig','createMasqueradeService','configure']) if (typeof api[name] !== 'function') throw new Error('missing root export: '+name); if(typeof api.stubsRoot !== 'string') throw new Error('missing stubsRoot'); for (const table of ['modes','events']) await access(join(api.stubsRoot,'make/migration/create_masquerade_'+table+'.stub')); await access(join(api.stubsRoot,'config/masquerade.stub'));`

const providerProbe = `
  import assert from 'node:assert/strict'
  const provider = await import('@kevinjohn/adonisjs-masquerade/masquerade_provider')
  assert.equal(typeof provider.default, 'function')
  await assert.rejects(
    import('@kevinjohn/adonisjs-masquerade/providers/masquerade_provider'),
    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }
  )
`

const pgEnv = {
  ...baseEnv,
  DB_CLIENT: 'pg',
  DB_HOST: process.env.DB_HOST ?? '127.0.0.1',
  DB_PORT: process.env.DB_PORT ?? '55432',
  DB_USER: process.env.DB_USER ?? 'account_kit',
  DB_PASSWORD: process.env.DB_PASSWORD ?? '',
  DB_DATABASE: process.env.DB_DATABASE ?? 'package_test',
}

const run = (
  cwd: string,
  command: string[],
  name: string,
  env: NodeJS.ProcessEnv = baseEnv,
  cleanup = false
) => processRunner.run(cwd, command, name, env, cleanup)

async function schema(
  cwd: string,
  name: string,
  action: 'create' | 'drop',
  env: NodeJS.ProcessEnv
) {
  const sql =
    action === 'create' ? `create schema ${name}` : `drop schema if exists ${name} cascade`
  await run(
    cwd,
    [
      'exec',
      'node',
      '--input-type=module',
      '--eval',
      `import pg from 'pg'; const client=new pg.Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_DATABASE}); await client.connect(); try {await client.query(${JSON.stringify(sql)})} finally {await client.end()}`,
    ],
    `${name}_${action}`,
    env,
    action === 'drop'
  )
}

// Each profile installs a full app; a passing run removes them, a failing run keeps them to inspect.
const consumerApps: string[] = []
try {
  for (const selected of profile === 'all' ? ['floor', 'latest'] : [profile]) {
    const versions: Record<string, string> = { ...floor }
    if (selected === 'latest')
      for (const name of Object.keys(floor)) {
        const listed: unknown = JSON.parse(
          await run(
            root,
            ['view', `${name}@${ranges[name]}`, 'version', '--json'],
            `latest_${name.replaceAll('/', '_')}`
          )
        )
        versions[name] = selectRegistryVersion(name, listed)
      }
    const app = await mkdtemp(join(tmpdir(), `masquerade_consumer_${selected}_`))
    consumerApps.push(app)
    console.log(`[consumer] isolated ${selected} app: ${app}`)
    await cp(join(root, 'examples/native-session'), app, {
      recursive: true,
      filter: (source) =>
        !relative(join(root, 'examples/native-session'), source)
          .split('/')
          .some((part) => ['node_modules', 'build', 'tmp', '.git', '.adonisjs'].includes(part)),
    })
    await mkdir(join(app, 'tmp'), { recursive: true })
    const manifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
    if (suite) {
      await verifyOriginalPins(
        [
          { path: 'examples/native-session/package.json', value: manifest },
          ...suite.archives.map((archive) => ({
            path: archive.path,
            value: JSON.parse(
              execFileSync('tar', ['-xOf', archive.path, 'package/package.json'], {
                encoding: 'utf8',
              })
            ),
          })),
        ],
        suite.archives,
        { path: 'examples/native-session/package.json', name: suite.candidate.name }
      )
      Object.assign(manifest.dependencies, suiteDependencies(runtimeArchives))
    }
    for (const [name, version] of Object.entries(versions)) {
      const section = name in manifest.devDependencies ? 'devDependencies' : 'dependencies'
      manifest[section][name] = version
    }
    // Vite 6.0.2 requires Core >=7.5; 6.0.1 declares compatibility with Core 7.0.
    if (selected === 'floor') manifest.dependencies['@adonisjs/vite'] = '6.0.1'
    manifest.dependencies['@kevinjohn/adonisjs-masquerade'] = 'file:./package.tgz'
    await writeFile(
      join(app, 'pnpm-workspace.yaml'),
      JSON.stringify(
        {
          overrides: { ...versions, ...(suite ? suiteOverrides(runtimeArchives) : {}) },
          allowBuilds: manifest.allowScripts,
        },
        null,
        2
      ) + '\n'
    )
    await cp(artifact, join(app, 'package.tgz'))
    await writeFile(join(app, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    const installation = await run(app, ['install', '--no-frozen-lockfile'], `${selected}_install`)
    if (/unmet peer|issues with peer dependencies|ERR_PNPM_PEER_DEP/i.test(installation))
      throw new Error('Consumer installation reports incompatible peer requirements')
    const storeEntries = await readdir(join(app, 'node_modules/.pnpm'))
    const semverEntry = storeEntries.find((entry) => entry.startsWith('semver@'))
    if (!semverEntry)
      throw new Error('Peer validation requires the installed tooling semver module')
    const requireTool = createRequire(join(app, 'package.json'))
    const semver = requireTool(
      join(app, 'node_modules/.pnpm', semverEntry, 'node_modules/semver')
    ) as { satisfies(version: string, range: string): boolean }
    const tooling: Record<string, string> = {}
    const dependencies: Record<string, string> = {}
    const installedPackages: Record<
      string,
      { version: string; peerDependencies?: Record<string, string> }
    > = {}
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      installedPackages[name] = JSON.parse(
        await readFile(join(app, 'node_modules', name, 'package.json'), 'utf8')
      )
      if (name in manifest.devDependencies) tooling[name] = installedPackages[name].version
      else dependencies[name] = installedPackages[name].version
    }
    let peerChecks = 0
    for (const [name, info] of Object.entries(installedPackages))
      for (const [peer, range] of Object.entries(info.peerDependencies ?? {})) {
        const installed = installedPackages[peer]
        if (!installed) continue
        peerChecks++
        if (!semver.satisfies(installed.version, range))
          throw new Error(
            `${name}@${info.version} requires peer ${peer}@${range}, installed ${installed.version}`
          )
      }

    const resolved: Record<string, string> = {}
    for (const [name, version] of Object.entries(versions)) {
      const installed = JSON.parse(
        await readFile(join(app, 'node_modules', name, 'package.json'), 'utf8')
      )
      resolved[name] = installed.version
      if (installed.version !== version)
        throw new Error(`${selected}: ${name} resolved ${installed.version}, expected ${version}`)
    }
    if (suite)
      for (const archive of runtimeArchives)
        await verifyInstalledArchive(archive, join(app, 'node_modules', archive.name))
    await run(
      app,
      ['exec', 'node', '--input-type=module', '--eval', rootProbe],
      `${selected}_optional_import`
    )
    await run(
      app,
      ['exec', 'node', '--input-type=module', '--eval', providerProbe],
      `${selected}_provider_exports`
    )
    await verifyConsumerEventTypes(app, (command) => run(app, command, `${selected}_event_types`))
    await verifyConfigure(app, selected)
    if (args.has('scaffold-only')) {
      await writeFile(
        join(directory, `${selected}_scaffold.json`),
        JSON.stringify(
          {
            packageSha256: digest,
            profile: selected,
            versions: resolved,
            tooling,
            peerChecks,
            generatedScaffoldTypecheck: 'passed',
          },
          null,
          2
        ) + '\n'
      )
      console.log(`[consumer] PASS ${selected} packed scaffold typecheck`)
      continue
    }
    await run(app, ['lint'], `${selected}_lint`)
    await run(app, ['build'], `${selected}_build`)
    for (const engine of database === 'all' ? ['sqlite', 'pg'] : [database]) {
      const schemaName = `consumer_${selected}_${randomUUID().replaceAll('-', '')}`
      if (engine === 'pg' && !ownsPostgres && process.env.CONSUMER_PG_EXTERNAL !== '1') {
        try {
          const output = await run(root, ['pg:start'], 'postgres_start')
          ownsPostgres = !output.includes('already running')
        } catch (error) {
          if (
            error instanceof ConsumerCommandError &&
            error.commandName === 'postgres_start' &&
            /server started/i.test(error.output) &&
            !/already running/i.test(error.output)
          ) {
            ownsPostgres = true
          }
          throw error
        }
      }
      const env: NodeJS.ProcessEnv =
        engine === 'pg'
          ? {
              ...pgEnv,
              DB_SCHEMA: schemaName,
              DB_TEST_DATABASE: pgEnv.DB_DATABASE,
              DB_TEST_SCHEMA: schemaName,
            }
          : { ...baseEnv, DB_CLIENT: 'sqlite' }
      const target = engine === 'pg' ? nativePgTarget(env, schemaName) : undefined
      let engineFailure: unknown
      let ownsSchema = false
      let hasLease = false
      try {
        if (engine === 'pg' && target) {
          try {
            await schema(app, schemaName, 'create', env)
          } catch (error) {
            console.error(`[consumer] CREATE SCHEMA not confirmed; left ${schemaName} untouched`)
            throw error
          }
          ownsSchema = true
          env.NATIVE_PG_TEST_LEASE = await issueNativePgLease(app, target)
          env.NATIVE_PG_TEST_LEASE_OWNER = String(process.pid)
          hasLease = true
        }
        await run(app, ['typecheck'], `${selected}_${engine}_typecheck`, env)
        const functional = await run(
          app,
          ['test', 'functional'],
          `${selected}_${engine}_functional`,
          env
        )
        const tokenOnly = await run(
          app,
          ['test', 'token-only'],
          `${selected}_${engine}_token_only`,
          { ...env, MASQUERADE_TRANSPORT: 'tokens' }
        )
        const report = await run(app, ['test:report'], `${selected}_${engine}_report`, env)
        const credentials = await run(
          app,
          ['test:credentials'],
          `${selected}_${engine}_credentials`,
          env
        )
        const passCount = (text: string) => {
          const match = text.match(/(\d+)\s+passed/)
          if (!match || Number(match[1]) === 0) throw new Error('Expected passing consumer tests')
          return Number(match[1])
        }
        results.push({
          profile: selected,
          database: engine,
          peerRanges: ranges,
          versions: resolved,
          tooling,
          dependencies,
          peerChecks,
          incompatiblePeerWarnings: [],
          functional: passCount(functional),
          tokenOnly: passCount(tokenOnly),
          report: passCount(report),
          credentials: passCount(credentials),
          generatedScaffoldTypecheck: 'passed',
          fixtureLint: 'passed',
          fixtureBuild: 'passed',
          packageSha256: digest,
        })
        if (suite)
          await writeFile(
            process.env.SUITE_CONSUMER_EVIDENCE!,
            JSON.stringify(
              {
                name: suite.candidate.name,
                version: suite.candidate.version,
                sha256: digest,
                profile: selected,
                database: engine,
                archives: Object.fromEntries(
                  runtimeArchives.map(({ name, sha256 }) => [name, sha256])
                ),
              },
              null,
              2
            ) + '\n'
          )
        await writeFile(
          join(directory, 'results.json'),
          JSON.stringify(
            {
              artifact: basename(artifact),
              packageSha256: digest,
              nodeVersion: process.version,
              results,
            },
            null,
            2
          ) + '\n'
        )
        console.log(`[consumer] PASS ${selected}/${engine}`)
      } catch (error) {
        engineFailure = error
      } finally {
        if (hasLease) {
          try {
            await revokeNativePgLease(app)
          } catch (error) {
            engineFailure = combineFailures(engineFailure, error)
          }
        }
        if (ownsSchema) {
          try {
            await schema(app, schemaName, 'drop', env)
          } catch (error) {
            engineFailure = combineFailures(engineFailure, error)
          }
        }
      }
      if (engineFailure !== undefined) throw engineFailure
    }
  }
} catch (error) {
  let failure: unknown = error
  if (ownsPostgres) {
    try {
      await run(root, ['pg:stop'], 'postgres_stop', baseEnv, true)
    } catch (cleanupError) {
      failure = combineFailures(failure, cleanupError)
    }
  }
  console.error(`[consumer] FAILED: ${describeFailure(failure)}`)
  process.exitCode =
    processRunner.interruptedBy === 'SIGINT'
      ? 130
      : processRunner.interruptedBy === 'SIGTERM'
        ? 143
        : 1
}
if (process.exitCode === undefined) {
  if (ownsPostgres) {
    try {
      await run(root, ['pg:stop'], 'postgres_stop', baseEnv, true)
    } catch (error) {
      console.error(`[consumer] cleanup failed: ${describeFailure(error)}`)
      process.exitCode =
        processRunner.interruptedBy === 'SIGINT'
          ? 130
          : processRunner.interruptedBy === 'SIGTERM'
            ? 143
            : 1
    }
  }
}
if (process.exitCode === undefined)
  for (const app of consumerApps) await rm(app, { recursive: true, force: true })
if (process.exitCode === undefined) {
  console.log(
    `[consumer] Complete: ${args.has('scaffold-only') ? directory : join(directory, 'results.json')}`
  )
  if (processRunner.interruptedBy === 'SIGINT') process.exitCode = 130
  else if (processRunner.interruptedBy === 'SIGTERM') process.exitCode = 143
}

function combineFailures(primary: unknown, cleanup: unknown): AggregateError {
  return new AggregateError(
    primary === undefined ? [cleanup] : [primary, cleanup],
    'The consumer operation and cleanup both failed.'
  )
}

function describeFailure(error: unknown): string {
  if (error instanceof AggregateError) {
    return [error.message, ...[...error.errors].map(describeFailure)].join('\n')
  }
  return error instanceof Error ? error.message : String(error)
}
