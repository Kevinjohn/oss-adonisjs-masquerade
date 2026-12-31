import { Kernel } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { test } from '@japa/runner'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import EjectBarCommand from '../commands/eject_bar.ts'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_HTML, DEFAULT_BAR_JS } from '../src/http/bar/default_bar.ts'
import { getCommand, getMetaData } from './helpers/commands.ts'

async function runEject(rootDir: string, args: string[] = []) {
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        commands: [() => import('./helpers/commands.js')],
        providers: [() => import('@adonisjs/core/providers/app_provider')],
      },
    })
    .create(pathToFileURL(`${rootDir}/`))
  const app = ignitor.createApp('console')
  await app.init()
  const kernel = new Kernel(app)
  kernel.ui.switchMode('raw')
  const command = await kernel.create(EjectBarCommand, args)
  await command.exec()
  return { app, command, logs: kernel.ui.logger.getLogs() }
}

test.group('masquerade:eject-bar Ace command', () => {
  test('is discoverable through the package command loader', async ({ assert }) => {
    const metadata = await getMetaData()
    const entry = metadata.find((item) => item.commandName === 'masquerade:eject-bar')
    assert.isDefined(entry)
    assert.equal(entry?.flags.find((flag) => flag.flagName === 'dir')?.type, 'string')
    assert.equal(entry?.flags.find((flag) => flag.flagName === 'force')?.type, 'boolean')
    assert.equal(await getCommand(entry!), EjectBarCommand)
  })

  test('writes default bar.html, bar.css and bar.js and documents metaFiles', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-eject-'))
    try {
      const { command, logs } = await runEject(dir)
      assert.notEqual(command.exitCode, 1)
      const target = join(dir, 'resources/masquerade-bar')
      assert.equal(await readFile(join(target, 'bar.html'), 'utf8'), DEFAULT_BAR_HTML)
      assert.equal(await readFile(join(target, 'bar.css'), 'utf8'), DEFAULT_BAR_CSS)
      assert.equal(await readFile(join(target, 'bar.js'), 'utf8'), DEFAULT_BAR_JS)
      assert.isTrue(
        logs.some((entry) => entry.message.includes('bar: { source: "resources/masquerade-bar" }'))
      )
      assert.isTrue(
        logs.some(
          (entry) =>
            entry.message.includes('metaFiles') &&
            entry.message.includes('"resources/masquerade-bar/**"')
        )
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('supports --dir, refuses overwrite without --force and replaces with --force', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-eject-custom-'))
    try {
      const first = await runEject(dir, ['--dir=resources/custom-bar'])
      assert.notEqual(first.command.exitCode, 1)
      const htmlPath = join(dir, 'resources/custom-bar/bar.html')
      await writeFile(htmlPath, '<div>my custom bar</div>', 'utf8')

      const refused = await runEject(dir, ['--dir=resources/custom-bar'])
      assert.equal(refused.command.exitCode, 1)
      assert.equal(await readFile(htmlPath, 'utf8'), '<div>my custom bar</div>')
      assert.isTrue(
        refused.logs.some((entry) => entry.message.includes('Pass --force to replace them'))
      )

      const forced = await runEject(dir, ['--dir=resources/custom-bar', '--force'])
      assert.notEqual(forced.command.exitCode, 1)
      assert.equal(await readFile(htmlPath, 'utf8'), DEFAULT_BAR_HTML)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('restores pre-existing files when a forced overwrite fails partway through', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-eject-rollback-'))
    try {
      const target = join(dir, 'resources/masquerade-bar')
      await mkdir(join(target, 'bar.css'), { recursive: true })
      const htmlPath = join(target, 'bar.html')
      await writeFile(htmlPath, '<div>original custom html</div>', 'utf8')

      const failed = await runEject(dir, ['--force'])
      assert.equal(failed.command.exitCode, 1)
      assert.equal(await readFile(htmlPath, 'utf8'), '<div>original custom html</div>')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('does not overwrite files through a linked resources directory', async ({ assert }) => {
    const parent = await mkdtemp(join(tmpdir(), 'masquerade-eject-linked-'))
    const dir = join(parent, 'application')
    const shared = join(parent, 'shared-resources')
    try {
      await mkdir(dir)
      await mkdir(join(shared, 'masquerade-bar'), { recursive: true })
      for (const name of ['bar.html', 'bar.css', 'bar.js']) {
        await writeFile(join(shared, 'masquerade-bar', name), `shared ${name}`, 'utf8')
      }
      await symlink(shared, join(dir, 'resources'), 'dir')

      const result = await runEject(dir, ['--force'])

      for (const name of ['bar.html', 'bar.css', 'bar.js']) {
        assert.equal(await readFile(join(shared, 'masquerade-bar', name), 'utf8'), `shared ${name}`)
      }
      assert.equal(result.command.exitCode, 1)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  test('checks linked parents before creating a new folder and allows in-app targets', async ({
    assert,
  }) => {
    const parent = await mkdtemp(join(tmpdir(), 'masquerade-eject-parents-'))
    const app = join(parent, 'application')
    try {
      await mkdir(join(app, 'assets'), { recursive: true })
      await symlink(parent, join(app, 'shared'), 'dir')
      const outside = await runEject(app, ['--dir=shared/new-bar'])
      assert.instanceOf(outside.command.error, InvalidArgumentsException)
      assert.deepEqual(await readdir(parent), ['application'])

      await symlink(join(app, 'assets'), join(app, 'resources'), 'dir')
      const inside = await runEject(app)
      assert.notEqual(inside.command.exitCode, 1)
      assert.equal(
        await readFile(join(app, 'assets/masquerade-bar/bar.html'), 'utf8'),
        DEFAULT_BAR_HTML
      )
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  test('refuses a linked bar file before replacing other files', async ({ assert }) => {
    const parent = await mkdtemp(join(tmpdir(), 'masquerade-eject-linked-file-'))
    const dir = join(parent, 'application')
    const target = join(dir, 'resources/masquerade-bar')
    const shared = join(parent, 'shared.css')
    try {
      await mkdir(target, { recursive: true })
      await writeFile(shared, 'shared style')
      await symlink(shared, join(target, 'bar.css'))

      const { command } = await runEject(dir, ['--force'])
      assert.equal(await readFile(shared, 'utf8'), 'shared style')
      assert.equal(command.exitCode, 1)
      assert.instanceOf(command.error, InvalidArgumentsException)
      assert.deepEqual(await readdir(target), ['bar.css'])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  test('rejects empty, absolute, parent-escaping and non-directory --dir values', async ({
    assert,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'masquerade-eject-invalid-'))
    try {
      await writeFile(join(dir, 'occupied-file'), 'not a directory', 'utf8')
      for (const badDir of ['   ', '/tmp/outside', '../outside', 'occupied-file']) {
        const result = await runEject(dir, [`--dir=${badDir}`])
        assert.instanceOf(result.command.error, InvalidArgumentsException)
        assert.equal(result.command.exitCode, 1)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
