import { BaseCommand, flags } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_HTML, DEFAULT_BAR_JS } from '../src/http/bar/default_bar.ts'

const DEFAULT_DIR = 'resources/masquerade-bar'

const BAR_FILES = [
  { name: 'bar.html', content: DEFAULT_BAR_HTML },
  { name: 'bar.css', content: DEFAULT_BAR_CSS },
  { name: 'bar.js', content: DEFAULT_BAR_JS },
] as const

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

/** Copy the default masquerade bar HTML, CSS and JS into the host application for customisation. */
export default class EjectBarCommand extends BaseCommand {
  static commandName = 'masquerade:eject-bar'
  static description =
    'Copy the default masquerade bar HTML, CSS and JS files into the application for customisation'
  static options = { startApp: false }

  @flags.string({ description: 'Target directory relative to the application root' })
  declare dir: string

  @flags.boolean({ description: 'Overwrite existing masquerade bar files' })
  declare force: boolean

  async run(): Promise<void> {
    const rawDir = this.dir === undefined ? DEFAULT_DIR : this.dir.trim()
    if (rawDir.length === 0 || rawDir.includes('\0') || isAbsolute(rawDir))
      throw new InvalidArgumentsException(
        '--dir must be a non-empty path relative to the application root'
      )

    const appRoot = resolve(this.app.makePath())
    const targetDir = resolve(appRoot, rawDir)
    const relativeDir = relative(appRoot, targetDir)
    if (
      isAbsolute(relativeDir) ||
      relativeDir === '..' ||
      relativeDir.startsWith('../') ||
      relativeDir.startsWith('..\\')
    )
      throw new InvalidArgumentsException('--dir must stay within the application root')

    try {
      const targetInfo = await stat(targetDir)
      if (!targetInfo.isDirectory()) {
        throw new InvalidArgumentsException(
          `--dir target "${relativeDir || '.'}" already exists and is not a directory`
        )
      }
    } catch (error) {
      if (error instanceof InvalidArgumentsException) throw error
      if (errorCode(error) !== 'ENOENT') throw error
    }

    const existing: string[] = []
    if (!this.force) {
      for (const file of BAR_FILES) {
        try {
          await stat(join(targetDir, file.name))
          existing.push(file.name)
        } catch (error) {
          if (errorCode(error) !== 'ENOENT') throw error
        }
      }
    }
    if (existing.length > 0) {
      this.logger.error(
        `Refusing to overwrite existing file(s) in ${relativeDir || '.'}: ${existing.join(', ')}. Pass --force to replace them.`
      )
      this.exitCode = 1
      return
    }

    await mkdir(targetDir, { recursive: true })
    const rollbackEntries: { path: string; previous?: Buffer }[] = []
    const writeFlag = this.force ? 'w' : 'wx'
    try {
      for (const file of BAR_FILES) {
        const destination = join(targetDir, file.name)
        let previous: Buffer | undefined
        if (this.force) {
          try {
            previous = await readFile(destination)
          } catch (error) {
            if (errorCode(error) !== 'ENOENT') throw error
          }
          // Register before truncating with 'w' so pre-existing content is always restored on failure.
          rollbackEntries.push({ path: destination, previous })
        }
        const handle = await open(destination, writeFlag)
        // For 'wx', register only after exclusive creation succeeds so an EEXIST failure never deletes another writer's file.
        if (!this.force) rollbackEntries.push({ path: destination })
        try {
          await handle.writeFile(file.content, 'utf8')
        } finally {
          await handle.close()
        }
        this.logger.action(`create ${this.app.relativePath(destination)}`).succeeded()
      }
    } catch (error) {
      for (const entry of rollbackEntries.reverse()) {
        try {
          if (entry.previous !== undefined) {
            await writeFile(entry.path, entry.previous)
          } else {
            await rm(entry.path, { force: true })
          }
        } catch (rollbackError) {
          this.logger.warning(
            `Could not restore ${this.app.relativePath(entry.path)}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
          )
        }
      }
      if (!this.force && errorCode(error) === 'EEXIST') {
        this.logger.error(
          `Refusing to overwrite existing file(s) in ${relativeDir || '.'}. Pass --force to replace them.`
        )
        this.exitCode = 1
        return
      }
      throw error
    }

    const sourcePath = (relativeDir || '.').replace(/\\/g, '/')
    this.logger.info(
      `Point config/masquerade.ts at this folder with: bar: { source: ${JSON.stringify(sourcePath)} }`
    )
    this.logger.info(
      `Copy these assets into production builds by adding { pattern: ${JSON.stringify(`${sourcePath}/**`)}, reloadServer: false } to metaFiles in adonisrc.ts.`
    )
  }
}
