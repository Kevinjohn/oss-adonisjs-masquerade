/**
 * Scoped handle returned by `fakeMasquerade`. Call `restore()` or bind with `using` to remove
 * the active overrides and return to the real masquerade service.
 */
export interface MasqueradeFake extends Disposable {
  /** Restore the real masquerade service methods. Safe to call more than once. */
  restore(): void
}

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
