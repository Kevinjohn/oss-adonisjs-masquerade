import { E_MASQUERADE_STORE_UNAVAILABLE, E_MASQUERADE_UNAVAILABLE } from './errors.ts'

/**
 * Formats an error cause for operator CLI output, following nested store-unavailable causes up to
 * eight levels and returning its code or class name with its message when available.
 */
export function formatErrorCause(cause: unknown): string | undefined {
  if (cause === undefined || cause === null) return undefined
  let current: unknown = cause
  for (let depth = 0; depth < 8; depth++) {
    if (
      current instanceof E_MASQUERADE_STORE_UNAVAILABLE &&
      current.cause !== undefined &&
      current.cause !== null
    ) {
      current = current.cause
      continue
    }
    break
  }
  if (typeof current !== 'object' || current === null) return String(current)
  const record = current as { code?: unknown; message?: unknown; name?: unknown }
  const code = typeof record.code === 'string' && record.code.length > 0 ? record.code : undefined
  const className =
    current.constructor?.name && current.constructor.name !== 'Object'
      ? current.constructor.name
      : typeof record.name === 'string' && record.name.length > 0
        ? record.name
        : 'Error'
  const label =
    code === 'E_MASQUERADE_UNAVAILABLE' &&
    className !== 'UnavailableException' &&
    className !== 'Error'
      ? `${className} (${code})`
      : (code ?? className)
  const message =
    typeof record.message === 'string' && record.message.length > 0 ? record.message : undefined
  return message ? `${label}: ${message}` : label
}

/** Logs an unavailable error with a cause and returns true only when the command handled it. */
export function logUnavailableErrorCause(
  error: unknown,
  getLogger: () => { error(message: string): unknown }
): boolean {
  if (!(error instanceof E_MASQUERADE_UNAVAILABLE) || error.cause === undefined) return false
  const logger = getLogger()
  logger.error(error.message)
  const cause = formatErrorCause(error.cause)
  if (cause) logger.error(`Cause: ${cause}`)
  return true
}
