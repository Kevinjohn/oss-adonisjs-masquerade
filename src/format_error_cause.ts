import { E_MASQUERADE_STORE_UNAVAILABLE, E_MASQUERADE_UNAVAILABLE } from './errors.ts'

/** Format an error cause as `<code>: <message>` (or `<ClassName>: <message>`) for operator CLI output. */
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

/** Log the command-level unavailable error and its formatted cause when one is present. */
export function logUnavailableErrorCause(
  error: unknown,
  logger: { error(message: string): unknown }
): boolean {
  if (!(error instanceof E_MASQUERADE_UNAVAILABLE) || error.cause === undefined) return false
  logger.error(error.message)
  const cause = formatErrorCause(error.cause)
  if (cause) logger.error(`Cause: ${cause}`)
  return true
}
