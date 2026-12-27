import type Configure from '@adonisjs/core/commands/configure'
import { EnvLoader } from '@adonisjs/core/env'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { access, lstat, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import type * as TypeScript from 'typescript'

/**
 * Scaffold a fail-closed native session and Lucid setup and register its providers and commands.
 */
export async function configure(command: Configure): Promise<void> {
  const namespace = await readOption(command, 'namespace', 'Masquerade namespace')
  const directories = command.app.rcFile.directories
  const authFile = join(directories.config, 'auth.ts')
  const kernelFile = join(directories.start, 'kernel.ts')

  if (!isNamespace(namespace)) {
    command.logger.error(
      'Invalid namespace. Use 1–128 ASCII letters, numbers, _, ., :, or -; start with a letter or number.'
    )
    command.exitCode = 1
    return
  }
  const guard = await readOption(command, 'guard', 'Raw session guard name')
  if (!isGuardName(guard)) {
    command.logger.error(
      'Invalid guard name. Use 1–128 ASCII letters, numbers, _, or -; start with a letter.'
    )
    command.exitCode = 1
    return
  }

  if (!(await fileExists(command.app.configPath('auth.ts')))) {
    command.logger.error(
      `${authFile} was not found. Configure @adonisjs/auth first, then rerun this command.`
    )
    command.exitCode = 1
    return
  }

  // Every generated provider, config and limiter imports the starter kits' user model.
  const userModel = await resolveUserModelPath(command)
  if (
    !(await fileExists(command.app.makePath(`${userModel}.ts`))) &&
    !(await fileExists(command.app.makePath(`${userModel}.js`)))
  ) {
    command.logger.error(
      `The generated files import the user model from #models/user, but ${userModel}.ts was not found. Add the model there, as the AdonisJS starter kits do, then rerun this command.`
    )
    command.exitCode = 1
    return
  }

  try {
    await command.app.import('@adonisjs/assembler/code_transformer')
  } catch (error) {
    if (!isModuleNotFound(error)) throw error
    command.logger.error(
      'The AdonisJS assembler is required to register generated providers and commands. Install it with: pnpm add -D @adonisjs/assembler'
    )
    command.exitCode = 1
    return
  }

  try {
    await command.app.import('@adonisjs/lucid')
  } catch (error) {
    if (!isModuleNotFound(error)) throw error
    command.logger.error(
      'Lucid is required for the default store scaffold. Install and configure it with: node ace add @adonisjs/lucid'
    )
    command.exitCode = 1
    return
  }

  const migrationFolders = await resolveMigrationFolders(command)
  const migrations = await resolveMigrationPathsOrReport(command, migrationFolders)
  if (!migrations) return
  const migrationDestinations = migrations.map((migration) =>
    command.app.relativePath(migration.path)
  )
  const banner = command.parsedFlags.banner === true
  const formControllerRequested =
    command.parsedFlags.formController === true || command.parsedFlags['form-controller'] === true
  // The banner's stop form posts HTML, which only the form controller answers with a redirect.
  const formController = banner || formControllerRequested
  const fileDestinations = [
    join(directories.services, 'masquerade_user_provider.ts'),
    join(directories.config, 'masquerade.ts'),
    join(directories.providers, 'masquerade_native_provider.ts'),
  ]
  const bannerDestinations = [
    join(directories.middleware, 'share_masquerade_status_middleware.ts'),
    join(directories.views, 'components/masquerade/banner.edge'),
  ]
  const formControllerDestination = join(
    directories.httpControllers,
    'masquerade_form_controller.ts'
  )
  const controlRoutes =
    command.parsedFlags.controlRoutes === true || command.parsedFlags['control-routes'] === true
  const routeDestinations = [
    join(directories.start, formController ? 'masquerade_form_routes.ts' : 'masquerade_routes.ts'),
    join(directories.start, 'masquerade_limiter.ts'),
  ]
  if (controlRoutes && !(await fileExists(command.app.configPath('limiter.ts')))) {
    command.logger.error('Configure @adonisjs/limiter before requesting --control-routes.')
    command.exitCode = 1
    return
  }
  // Both profiles name their routes masquerade.status/start/stop, so a second one breaks boot.
  if (controlRoutes || formController) {
    const other = formController ? 'masquerade_routes' : 'masquerade_form_routes'
    const otherFile = join(directories.start, `${other}.ts`)
    const preloaded = await readRcFile(command).then((source) =>
      new RegExp(`['"\`]#start/${other}['"\`]`).test(source)
    )
    if (preloaded || (await fileExists(command.app.makePath(otherFile)))) {
      command.logger.error(
        `${otherFile} and its adonisrc.ts preload #start/${other} already register the masquerade.status, masquerade.start and masquerade.stop routes. Remove that file and preload before switching the control-route profile, then rerun configure.`
      )
      command.exitCode = 1
      return
    }
    // Controls mounted by hand in start/routes.ts use the same route names. A call to
    // registerRoutes( mounts the JSON profile; a reference to the form controller mounts the form
    // profile. A generated route file would register them twice, and a banner over JSON controls
    // would post its stop form to the JSON route.
    const routesFile = join(directories.start, 'routes.ts')
    const routes = await readHostFile(command.app.makePath(routesFile))
    const jsonByHand = /\bregisterRoutes\s*\(/.test(routes)
    const formByHand = /masquerade_form_controller/.test(routes)
    const handProfile = jsonByHand ? 'JSON' : 'form'
    if ((controlRoutes && (jsonByHand || formByHand)) || (formController && jsonByHand)) {
      command.logger.error(
        `${routesFile} already mounts the ${handProfile} Masquerade control routes by hand, which register masquerade.status, masquerade.start and masquerade.stop. ${controlRoutes ? 'Drop --control-routes or remove those routes' : 'Remove those routes before switching to the form controller'}, then rerun configure.`
      )
      command.exitCode = 1
      return
    }
  }
  const scaffolds: { destination: string; stub: string; state?: Record<string, unknown> }[] = [
    { destination: fileDestinations[0], stub: 'app/services/masquerade_user_provider.stub' },
    {
      destination: fileDestinations[1],
      stub: 'config/masquerade.stub',
      state: {
        namespaceLiteral: JSON.stringify(namespace),
        guardLiteral: JSON.stringify(guard),
        barDisabled: banner,
      },
    },
    { destination: fileDestinations[2], stub: 'providers/masquerade_native_provider.stub' },
    ...(banner
      ? [
          {
            destination: bannerDestinations[0],
            stub: 'app/middleware/share_masquerade_status_middleware.stub',
          },
          {
            destination: bannerDestinations[1],
            stub: 'resources/views/components/masquerade/banner.stub',
            state: { edgeOpen: '{{', edgeClose: '}}' },
          },
        ]
      : []),
    ...(formController
      ? [
          {
            destination: formControllerDestination,
            stub: 'app/controllers/masquerade_form_controller.stub',
          },
        ]
      : []),
    ...(controlRoutes
      ? [
          {
            destination: routeDestinations[1],
            stub: 'start/masquerade_limiter.stub',
            state: { guardQuoted: JSON.stringify(guard) },
          },
          {
            destination: routeDestinations[0],
            stub: formController
              ? 'start/masquerade_form_routes.stub'
              : 'start/masquerade_routes.stub',
            state: { guardQuoted: JSON.stringify(guard) },
          },
        ]
      : []),
  ]
  const existing = new Set<string>()
  for (const { destination } of scaffolds)
    if (await fileExists(command.app.makePath(destination))) existing.add(destination)
  // A kept config keeps its guard, so new route and limiter files must use the same one.
  const guardFiles = scaffolds.filter(
    ({ destination, state }) => state?.guardQuoted !== undefined && !existing.has(destination)
  )
  if (!command.force && existing.has(fileDestinations[1]) && guardFiles.length) {
    const config = await readFile(command.app.makePath(fileDestinations[1]), 'utf8')
    const keptGuard = /\bguard:\s*("(?:[^"\\]|\\.)*"|'[^'\\]*')/.exec(config)?.[1]
    const kept = keptGuard?.startsWith('"')
      ? (JSON.parse(keptGuard) as string)
      : keptGuard?.slice(1, -1)
    if (kept === undefined)
      command.logger.warning(
        `Could not read the guard in ${fileDestinations[1]}. The new files ${guardFiles.map(({ destination }) => destination).join(', ')} use the guard ${guard}; check that the config uses the same guard.`
      )
    else if (kept !== guard) {
      command.logger.error(
        `${fileDestinations[1]} is kept and uses the guard ${kept}, but --guard is ${guard}. Rerun with --guard ${kept}, or with --force to replace the config.`
      )
      command.exitCode = 1
      return
    }
  }
  if (existing.size)
    command.logger.info(
      command.force
        ? `--force replaces the existing Masquerade files ${[...existing].join(', ')}. Existing migrations are kept.`
        : `Kept the existing Masquerade files ${[...existing].join(', ')}. Rerun with --force to replace every listed file; existing migrations are always kept.`
    )

  if (banner && !formControllerRequested)
    command.logger.info(
      '--banner also generates the form controller, so the banner stop form receives an HTML redirect.'
    )
  const codemods = await command.createCodemods()
  codemods.overwriteExisting = command.force === true
  let codemodError: unknown
  codemods.on('error', (error: unknown) => {
    codemodError = error
  })
  const generated = []
  for (const { destination, stub, state } of scaffolds) {
    if (command.force || !existing.has(destination))
      generated.push(await codemods.makeUsingStub(command.stubsRoot, stub, state ?? {}))
  }
  for (const migration of migrations.filter((entry) => !entry.exists)) {
    codemods.overwriteExisting = false
    generated.push(
      await codemods.makeUsingStub(
        command.stubsRoot,
        `make/migration/create_masquerade_${migration.table}.stub`,
        {
          // migrationsPath resolves through a URL; preserve literal characters in the folder.
          migrationDirectory: relative(command.app.migrationsPath(), dirname(migration.path))
            .split(sep)
            .map((segment) => encodeURIComponent(segment))
            .join('/'),
          migrationFile: basename(migration.path),
        }
      )
    )
    codemods.overwriteExisting = command.force === true
  }
  if (generated.some((result) => 'status' in result && result.status === 'skipped')) {
    command.logger.error(
      'One or more generated paths already existed and were skipped. No providers or commands were registered; review the partial files and rerun with --force if replacement is intended.'
    )
    command.exitCode = 1
    return
  }
  type RcFileUpdater = Parameters<typeof codemods.updateRcFile>[0]
  await codemods.updateRcFile(((rcFile: {
    addProvider(provider: string): unknown
    addCommand(command: string): unknown
    addPreloadFile(modulePath: string): unknown
  }) => {
    rcFile.addProvider('#providers/masquerade_native_provider')
    rcFile.addProvider('@kevinjohn/adonisjs-masquerade/masquerade_provider')
    rcFile.addCommand('@kevinjohn/adonisjs-masquerade/commands')
    if (controlRoutes)
      rcFile.addPreloadFile(
        formController ? '#start/masquerade_form_routes' : '#start/masquerade_routes'
      )
  }) as RcFileUpdater)
  await codemods.registerMiddleware('named', [
    { name: 'masquerade', path: '@kevinjohn/adonisjs-masquerade/route_marker_middleware' },
  ])
  // Appended to the router stack, so it runs after initialize_auth and silent_auth.
  if (banner)
    await codemods.registerMiddleware('router', [
      { path: '#middleware/share_masquerade_status_middleware', position: 'after' },
    ])
  if (codemodError || (typeof command.exitCode === 'number' && command.exitCode !== 0)) {
    command.logger.error(
      'Generated files are present, but AdonisJS registration failed. Resolve the reported codemod error before booting the package.'
    )
    command.exitCode = 1
    return
  }

  const rawGuardKey = JSON.stringify(guard)
  const effectiveGuardKey = JSON.stringify(`${guard}_effective`)
  const steps = [
    `Register () => import('@kevinjohn/adonisjs-masquerade/masquerade_context_middleware') as router middleware in ${kernelFile}, after initialize_auth and before any silent_auth middleware.`,
    `In ${authFile}, pass the generated userProvider from #services/masquerade_user_provider to your raw sessionGuard. Keep it named ${guard}, then make ${effectiveGuardKey} the default: guards: { ${rawGuardKey}: rawGuard, ${effectiveGuardKey}: effectiveSessionGuard(rawGuard) }. Import effectiveSessionGuard from @kevinjohn/adonisjs-masquerade/auth.`,
    'Implement the generated account incarnation, security stamp, active-account checks, and deny-by-default permissions using your account model. Make stamps change on privilege, password and suspension changes, and when all sessions are revoked.',
    `Review the migrations ${migrationDestinations.join(', ')}, back up the database, then run: node ace migration:run`,
    ...(controlRoutes
      ? [
          `Review the limiter budgets in ${routeDestinations[1]} and the routes in ${routeDestinations[0]}, which adonisrc.ts now preloads. Keep Shield CSRF enabled.`,
        ]
      : formController
        ? [
            `Mount GET /masquerade on MasqueradeController and POST /masquerade/start|stop on #controllers/masquerade_form_controller as routes named masquerade.status, masquerade.start and masquerade.stop, behind middleware.auth({ guards: [${rawGuardKey}] }) with separate start/stop limiters. Keep Shield CSRF enabled.${banner ? ' The banner shows its stop form only when a POST route is named masquerade.stop.' : ''}`,
          ]
        : [
            `Define separate start and stop limiters, then mount the controls with runtime.registerRoutes(router, { auth: middleware.auth, guard: ${rawGuardKey}, startLimiter, stopLimiter }), importing runtime from @kevinjohn/adonisjs-masquerade/services/main. Keep Shield CSRF enabled.`,
          ]),
    ...(formController
      ? [
          `Edit ${formControllerDestination} for your host redirect destinations and localised flash handling.`,
        ]
      : []),
    ...(banner
      ? [
          `Include components/masquerade/banner in an authenticated Edge layout. ${bannerDestinations[0]} is registered at the end of the router middleware in ${kernelFile}.`,
        ]
      : []),
    'Context enforcement starts in enforce mode. Add a context token to each unsafe business form and client. For an existing application, explicitly select report during rollout, then return to enforce. Host-managed retention never prunes idle rows.',
  ]
  command.logger.info(
    'Masquerade scaffold generated. Complete these steps before enabling masquerade routes:'
  )
  steps.forEach((step, index) => command.logger.info(`${index + 1}. ${step}`))
}

async function readOption(
  command: Configure,
  key: 'namespace' | 'guard',
  label: string
): Promise<string | undefined> {
  const value = command.parsedFlags[key]
  if (value === undefined) return command.prompt.ask(label)
  if (typeof value === 'string') return value
  if (typeof value !== 'number') return undefined
  // Ace converts numeric-looking flags before configure sees them. Preserve the supplied text only
  // when it parses to Ace's value: process.argv can belong to an outer command.
  const texts = new Set(
    readRawFlags(key, process.argv.slice(2)).filter(
      (text): text is string => text !== undefined && text.trim() !== '' && Number(text) === value
    )
  )
  return texts.size === 1 ? [...texts][0] : String(value)
}

function readRawFlags(name: string, argv: readonly string[]): (string | undefined)[] {
  const flag = `--${name}`
  const values: (string | undefined)[] = []
  for (const [index, argument] of argv.entries()) {
    if (argument === '--') break
    if (argument === flag) {
      const value = argv[index + 1]
      values.push(value?.startsWith('-') ? undefined : value)
    } else if (argument.startsWith(`${flag}=`)) values.push(argument.slice(flag.length + 1))
  }
  return values
}

type DatabaseConfig = {
  connection?: string
  connections?: Record<string, { migrations?: { paths?: unknown } }>
  /** The config level configure could not read statically, when it falls back to the default. */
  unreadable?: string
}

/** The default connection's migration directories, resolved as Lucid resolves them. */
async function resolveMigrationFolders(command: Configure): Promise<[string, ...string[]]> {
  // Configure runs before the application boots, so config/database.ts is read directly.
  const database =
    command.app.config?.get<DatabaseConfig | undefined>('database', undefined) ??
    (await loadDatabaseConfig(command))
  const paths = database?.connection
    ? database.connections?.[database.connection]?.migrations?.paths
    : undefined
  const [first, ...rest] = Array.isArray(paths)
    ? paths.filter((path): path is string => typeof path === 'string' && path.length > 0)
    : []
  const resolveFolder = (path: string) => fileURLToPath(new URL(path, command.app.appRoot))
  if (first === undefined) {
    const directory =
      command.app.relativePath(command.app.migrationsPath()) || 'database/migrations'
    if (database?.unreadable)
      command.logger.warning(
        `Could not read ${database.unreadable} in config/database.ts, so the migrations go to the default folder ${directory}. Move them if your migrations belong elsewhere.`
      )
    return [resolveFolder(`./${directory}`)]
  }
  return [resolveFolder(first), ...rest.map(resolveFolder)]
}

/** Where the host's `#models/*` import maps `#models/user`, without an extension. */
async function resolveUserModelPath(command: Configure): Promise<string> {
  let text: string | undefined
  try {
    text = await readFile(command.app.makePath('package.json'), 'utf8')
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'))
      throw error
  }
  // A package.json that exists but is not JSON stops configure rather than guessing the path.
  const target: unknown = text === undefined ? undefined : JSON.parse(text)?.imports?.['#models/*']
  return typeof target === 'string' && target.includes('*')
    ? target
        .replace('*', 'user')
        .replace(/^\.\//, '')
        .replace(/\.[cm]?[jt]s$/, '')
    : join(command.app.rcFile.directories.models, 'user')
}

/**
 * Inspect `config/database.ts` statically without executing application code (such as `#start/env`).
 * Returns `undefined` when the file is absent or declares no migration paths, and `unreadable` naming
 * the level that is not a static literal; throws when the file cannot be read or parsed.
 */
async function loadDatabaseConfig(command: Configure): Promise<DatabaseConfig | undefined> {
  const path = command.app.configPath('database.ts')
  let source: string
  try {
    source = await readFile(path, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
  const ts = await import('typescript')
  const diagnostics = ts.transpileModule(source, {
    fileName: 'database.ts',
    compilerOptions: { target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  }).diagnostics
  if (diagnostics?.some((item) => item.category === ts.DiagnosticCategory.Error))
    throw new InvalidArgumentsException('Could not parse config/database.ts')
  const file = ts.createSourceFile('database.ts', source, ts.ScriptTarget.Latest, true)
  const fields = extractDatabaseConfigFields(ts, file)
  if (!fields) return { unreadable: 'connection and connections' }
  const selected = await resolveSelectedConnection(
    ts,
    file,
    fields.connection,
    fileURLToPath(command.app.appRoot)
  )
  if (!selected) return { unreadable: 'connection' }
  // An absent entry keeps Lucid's default; one that is not a static object literal cannot be read.
  const connections = literalProperties(ts, fields.connections)
  if (!connections) return { unreadable: 'connections' }
  const settingsNode = connections.get(selected)
  const settings = settingsNode && literalProperties(ts, settingsNode)
  if (settingsNode && !settings) return { unreadable: `connections.${selected}` }
  const migrationsNode = settings?.get('migrations')
  const migrations = migrationsNode && literalProperties(ts, migrationsNode)
  if (migrationsNode && !migrations) return { unreadable: `connections.${selected}.migrations` }
  const pathsNode = migrations && unwrapExpression(ts, migrations.get('paths'))
  if (!pathsNode) return undefined
  if (!ts.isArrayLiteralExpression(pathsNode)) {
    throw new InvalidArgumentsException(
      'Could not resolve migrations.paths in config/database.ts. Use static paths before running configure.'
    )
  }
  const paths: string[] = []
  for (const entry of pathsNode.elements) {
    const directory = literalString(ts, entry)
    if (!directory) {
      throw new InvalidArgumentsException(
        'Could not resolve migrations.paths in config/database.ts. Use non-empty static paths before running configure.'
      )
    }
    paths.push(directory)
  }
  return {
    connection: selected,
    connections: { [selected]: { migrations: { paths } } },
  }
}

type Compiler = typeof TypeScript

function unwrapExpression(
  ts: Compiler,
  node: TypeScript.Expression | undefined
): TypeScript.Expression | undefined {
  let current = node
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression
  }
  return current
}

function literalString(ts: Compiler, node: TypeScript.Node | undefined): string | undefined {
  const value = node && ts.isExpression(node) ? unwrapExpression(ts, node) : node
  if (!value) return undefined
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text
  return undefined
}

function literalProperties(
  ts: Compiler,
  node: TypeScript.Expression | undefined
): Map<string, TypeScript.Expression> | undefined {
  const object = unwrapExpression(ts, node)
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined
  const properties = new Map<string, TypeScript.Expression>()
  for (const property of object.properties) {
    if (
      !ts.isPropertyAssignment(property) ||
      !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
      properties.has(property.name.text)
    )
      return undefined
    properties.set(property.name.text, property.initializer)
  }
  return properties
}

function findImport(ts: Compiler, file: TypeScript.SourceFile, specifier: string) {
  return file.statements
    .filter(ts.isImportDeclaration)
    .find(
      (node) =>
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === specifier &&
        !node.importClause?.isTypeOnly
    )
}

function defaultExportExpression(
  ts: Compiler,
  file: TypeScript.SourceFile
): TypeScript.Expression | undefined {
  const exports = file.statements.filter(ts.isExportAssignment)
  if (exports.length !== 1 || exports[0].isExportEquals) return undefined
  const expression = unwrapExpression(ts, exports[0].expression)
  if (!expression || !ts.isIdentifier(expression)) return expression
  const binding = expression.text
  const match = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) =>
      statement.declarationList.declarations.map((declaration) => ({ statement, declaration }))
    )
    .find(
      ({ declaration }) => ts.isIdentifier(declaration.name) && declaration.name.text === binding
    )
  if (!match) return undefined
  const { statement, declaration } = match
  if (
    statement.pos >= exports[0].pos ||
    !(statement.declarationList.flags & ts.NodeFlags.Const) ||
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ||
    !declaration.initializer
  ) {
    throw new InvalidArgumentsException(
      'Could not resolve the default export of config/database.ts. Declare it as a local const before exporting it.'
    )
  }
  const { name, initializer } = declaration
  function hasOtherReference(node: TypeScript.Node): boolean {
    if (node === name || node === expression || ts.isTypeQueryNode(node)) return false
    if (ts.isIdentifier(node) && node.text === binding) return true
    return ts.forEachChild(node, (child) => hasOtherReference(child) || undefined) ?? false
  }
  return hasOtherReference(file) ? undefined : unwrapExpression(ts, initializer)
}

function extractDatabaseConfigFields(
  ts: Compiler,
  file: TypeScript.SourceFile
): { connection: TypeScript.Expression; connections: TypeScript.Expression } | undefined {
  const exported = defaultExportExpression(ts, file)
  if (exported) {
    let target: TypeScript.Expression | undefined = exported
    if (ts.isCallExpression(target)) {
      const lucid = findImport(ts, file, '@adonisjs/lucid')?.importClause?.namedBindings
      const define =
        lucid && ts.isNamedImports(lucid)
          ? lucid.elements.find(
              (item) => !item.isTypeOnly && (item.propertyName ?? item.name).text === 'defineConfig'
            )?.name.text
          : undefined
      target =
        define &&
        !target.questionDotToken &&
        target.arguments.length === 1 &&
        ts.isIdentifier(target.expression) &&
        target.expression.text === define
          ? target.arguments[0]
          : undefined
    }
    const config = literalProperties(ts, target)
    const connection = config?.get('connection')
    const connections = config?.get('connections')
    if (connection && connections) return { connection, connections }
  }
  const named = new Map<string, TypeScript.Expression>()
  for (const statement of file.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer)
        named.set(declaration.name.text, declaration.initializer)
    }
  }
  const connection = named.get('connection')
  const connections = named.get('connections')
  return connection && connections ? { connection, connections } : undefined
}

async function resolveSelectedConnection(
  ts: Compiler,
  file: TypeScript.SourceFile,
  node: TypeScript.Expression,
  root: string
): Promise<string | undefined> {
  const direct = literalString(ts, node)
  if (direct !== undefined) return direct
  const call = unwrapExpression(ts, node)
  const envName = findImport(ts, file, '#start/env')?.importClause?.name?.text
  if (
    !envName ||
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression) ||
    !ts.isIdentifier(call.expression.expression) ||
    call.expression.expression.text !== envName ||
    call.expression.name.text !== 'get'
  )
    return undefined
  const [nameNode, defaultNode] = call.arguments
  if (
    call.questionDotToken ||
    call.expression.questionDotToken ||
    call.arguments.length > 2 ||
    literalString(ts, nameNode) !== 'DB_CONNECTION'
  )
    return undefined
  return (await readEnvironmentConnection(root)) ?? literalString(ts, defaultNode)
}

async function readEnvironmentConnection(root: string): Promise<string | undefined> {
  if (Object.hasOwn(process.env, 'DB_CONNECTION')) return process.env.DB_CONNECTION
  for (const path of new EnvLoader(root).getPaths()) {
    let content: string
    try {
      content = await readFile(path, 'utf8')
    } catch (error) {
      if (isNotFound(error)) continue
      throw error
    }
    const value = parseEnv(content).DB_CONNECTION
    if (value === undefined) continue
    // Resolve only static settings. The application's environment parser can interpolate values
    // and invoke custom identifiers, which configure must not execute to choose a migration path.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value))
      throw new InvalidArgumentsException(
        'Could not resolve DB_CONNECTION from the environment files. Set a literal DB_CONNECTION before running configure.'
      )
    return value
  }
  return undefined
}

/** The host's adonisrc.ts source, or an empty string when the file is absent. */
async function readRcFile(command: Configure): Promise<string> {
  return readHostFile(command.app.makePath('adonisrc.ts'))
}

/** A host file's text, or an empty string when it does not exist. */
async function readHostFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return ''
    throw error
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function isNamespace(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value) <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  )
}

function isGuardName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value) <= 128 &&
    /^[A-Za-z][A-Za-z0-9_-]*$/.test(value)
  )
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return false
    throw error
  }
}

/**
 * Locate each existing table migration or select a new destination. A failure is logged, sets the exit code
 * and returns undefined.
 */
async function resolveMigrationPathsOrReport(
  command: Configure,
  folders: [string, ...string[]]
): Promise<{ path: string; exists: boolean; table: 'modes' | 'events' }[] | undefined> {
  const { sourceFiles } = await import('@adonisjs/lucid/utils')
  const infos = await Promise.all(
    folders.map((folder) =>
      stat(folder).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    )
  )
  const file = folders.find((_, index) => infos[index] && !infos[index].isDirectory())
  if (file) {
    command.logger.error(
      `Expected a migration directory at ${command.app.relativePath(file)}. Point the default connection migrations.paths at directories and rerun configure.`
    )
    command.exitCode = 1
    return
  }
  const discovered = await Promise.all(
    folders.map(async (folder) => {
      const { files } = await sourceFiles(pathToFileURL(folder + sep), '.', false)
      return files
    })
  )
  const migrations: { path: string; exists: boolean; table: 'modes' | 'events' }[] = []
  const timestamp = Date.now()
  for (const [index, table] of (['modes', 'events'] as const).entries()) {
    const suffix = `create_masquerade_${table}`
    const existing = discovered
      .flat()
      .filter(({ absPath }) =>
        new RegExp(`^\\d{13}_${suffix}$`).test(basename(absPath, extname(absPath)))
      )
    if (existing.length > 1) {
      command.logger.error(
        `Multiple Masquerade ${table} migrations were found in the default connection. Review migration history before rerunning configure.`
      )
      command.exitCode = 1
      return
    }
    if (existing[0]) {
      migrations.push({ path: existing[0].absPath, exists: true, table })
      continue
    }
    const path = join(folders[0], `${timestamp + index}_${suffix}.ts`)
    const entry = await lstat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
    if (entry) {
      command.logger.error(
        `The migration destination ${command.app.relativePath(path)} is occupied by an entry that Lucid ignores. Move it out of the migration directory and rerun configure.`
      )
      command.exitCode = 1
      return
    }
    migrations.push({ path, exists: false, table })
  }
  return migrations
}

function isModuleNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND'
  )
}
