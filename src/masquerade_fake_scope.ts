import type { MasqueradeFake } from './types.ts'

/**
 * Idempotent disposable scope that clears one active test fake when restored or disposed.
 *
 * @internal
 */
export class MasqueradeFakeScope implements MasqueradeFake {
  #state: { kind: 'active'; release: () => void } | { kind: 'restored' }

  constructor(release: () => void) {
    this.#state = { kind: 'active', release }
  }

  restore(): void {
    if (this.#state.kind === 'restored') return
    const { release } = this.#state
    this.#state = { kind: 'restored' }
    release()
  }

  [Symbol.dispose](): void {
    this.restore()
  }
}
