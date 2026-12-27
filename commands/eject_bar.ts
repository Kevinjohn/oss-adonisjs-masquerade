import { BaseCommand, flags } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { DEFAULT_BAR_CSS, DEFAULT_BAR_HTML, DEFAULT_BAR_JS } from '../src/http/bar/default_bar.ts'

const DEFAULT_DIR = 'resources/masquerade-bar'

const BAR_FILES = [
  { name: 'bar.html', content: DEFAULT_BAR_HTML },
  { name: 'bar.css', content: DEFAULT_BAR_CSS },
  { name: 'bar.js', content: DEFAULT_BAR_JS },
] as const

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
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
    if (relativeDir === '..' || relativeDir.startsWith('../') || relativeDir.startsWith('..\\'))
      throw new InvalidArgumentsException('--dir must stay within the application root')

    const existing: string[] = []
    if (!this.force) {
      for (const file of BAR_FILES) {
        if (await fileExists(join(targetDir, file.name))) existing.push(file.name)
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
    for (const file of BAR_FILES) {
      const destination = join(targetDir, file.name)
      await writeFile(destination, file.content, 'utf8')
      this.logger.action(`create ${this.app.relativePath(destination)}`).succeeded()
    }

    const sourcePath = (relativeDir || '.').replace(/\\/g, '/')
    this.logger.info(
      `Point config/masquerade.ts at this folder with: bar: { source: ${JSON.stringify(sourcePath)} }`
    )
  }
}
