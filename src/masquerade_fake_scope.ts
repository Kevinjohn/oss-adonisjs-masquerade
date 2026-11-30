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
  #release?: () => void

  constructor(release: () => void) {
    this.#release = release
  }

  restore(): void {
    const release = this.#release
    if (!release) return
    this.#release = undefined
    release()
  }

  [Symbol.dispose](): void {
    this.restore()
  }
}
