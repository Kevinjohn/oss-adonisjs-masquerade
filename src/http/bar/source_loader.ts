import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

/** HTML, optional CSS and optional JS loaded for rendering the masquerade bar. */
export interface BarAssets {
  readonly html: string
  readonly css?: string
  readonly js?: string
}

/** Validated file or folder source for a host-supplied masquerade bar. */
export interface ResolvedBarSource {
  readonly kind: 'file' | 'directory'
  readonly path: string
  readonly htmlPath: string
}

const HTML_CANDIDATES = ['bar.html', 'index.html'] as const
const CSS_CANDIDATES = ['bar.css', 'style.css'] as const
const JS_CANDIDATES = ['bar.js', 'script.js'] as const

function invalidSource(): never {
  throw new InvalidArgumentsException('Invalid masquerade configuration: bar.source')
}

async function findFirstFile(
  directory: string,
  candidates: readonly string[]
): Promise<string | undefined> {
  for (const name of candidates) {
    const candidate = join(directory, name)
    try {
      const info = await stat(candidate)
      if (info.isFile()) return candidate
    } catch {
      // Try next candidate filename.
    }
  }
  return undefined
}

/** Resolve a configured `bar.source` path against the application root when relative. */
export function resolveBarSourcePath(source: string, appRoot?: string): string {
  return isAbsolute(source) ? source : resolve(appRoot ?? process.cwd(), source)
}

/** Validate that `bar.source` points at a readable HTML file or folder with `bar.html` / `index.html`. */
export async function validateBarSource(
  source: string,
  appRoot?: string
): Promise<ResolvedBarSource> {
  const fullPath = resolveBarSourcePath(source, appRoot)
  let info
  try {
    info = await stat(fullPath)
  } catch {
    invalidSource()
  }
  if (info.isFile()) {
    return Object.freeze({ kind: 'file', path: fullPath, htmlPath: fullPath })
  }
  if (info.isDirectory()) {
    const htmlPath = await findFirstFile(fullPath, HTML_CANDIDATES)
    if (!htmlPath) invalidSource()
    return Object.freeze({ kind: 'directory', path: fullPath, htmlPath })
  }
  invalidSource()
}

/** Load custom bar assets from a validated file or folder, caching in production. */
export class BarSourceLoader {
  readonly #source: ResolvedBarSource
  readonly #cache: boolean
  #cached?: Promise<BarAssets>

  constructor(source: ResolvedBarSource, options: { cache: boolean }) {
    this.#source = source
    this.#cache = options.cache
  }

  async load(): Promise<BarAssets> {
    if (!this.#cache) return this.#readFresh()
    return (this.#cached ??= this.#readFresh().catch((error: unknown) => {
      this.#cached = undefined
      throw error
    }))
  }

  async #readFresh(): Promise<BarAssets> {
    if (this.#source.kind === 'file') {
      const html = await readFile(this.#source.htmlPath, 'utf8')
      return Object.freeze({ html })
    }
    const htmlPath =
      (await findFirstFile(this.#source.path, HTML_CANDIDATES)) ?? this.#source.htmlPath
    const cssPath = await findFirstFile(this.#source.path, CSS_CANDIDATES)
    const jsPath = await findFirstFile(this.#source.path, JS_CANDIDATES)
    const [html, css, js] = await Promise.all([
      readFile(htmlPath, 'utf8'),
      cssPath ? readFile(cssPath, 'utf8') : Promise.resolve(undefined),
      jsPath ? readFile(jsPath, 'utf8') : Promise.resolve(undefined),
    ])
    return Object.freeze({
      html,
      ...(css !== undefined ? { css } : {}),
      ...(js !== undefined ? { js } : {}),
    })
  }
}
