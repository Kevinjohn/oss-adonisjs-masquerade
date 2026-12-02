import type { SkippedModeOwner } from './types.ts'

/** Report each skipped owner once per command, even when a later batch sees the same row. */
export class SkippedModeReporter {
  readonly #reported = new Set<string>()
  readonly #logger: { warning(message: string): void }

  constructor(logger: { warning(message: string): void }) {
    this.#logger = logger
  }

  readonly report = ({ namespace, actorId, actorIncarnation }: SkippedModeOwner): void => {
    const owner = JSON.stringify([namespace, actorId, actorIncarnation]).replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
      (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`
    )
    if (this.#reported.has(owner)) return
    this.#reported.add(owner)
    this.#logger.warning(
      `Skipped active mode with owner [namespace, actor, incarnation] ${owner}. Check the control store.`
    )
  }
}
