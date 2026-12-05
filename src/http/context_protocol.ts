/** Header carrying the caller's observed masquerade context token. */
export const CONTEXT_HEADER = 'X-Masquerade-Context'

/** Form body field carrying the caller's observed masquerade context token. */
export const CONTEXT_FIELD = '_masqueradeContext'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Safe HTTP methods do not require a context token unless the caller declares one. */
export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase())
}

/** Read the context token from the request header and body, reporting a mismatch as a conflict. */
export function readContextToken(ctx: {
  request: { header(key: string): string | undefined; body(): unknown }
}): {
  token: unknown
  conflict: boolean
} {
  const headerToken = ctx.request.header(CONTEXT_HEADER)
  const body = ctx.request.body()
  const formToken =
    body && typeof body === 'object' && !Array.isArray(body) && Object.hasOwn(body, CONTEXT_FIELD)
      ? (body as Record<string, unknown>)[CONTEXT_FIELD]
      : undefined
  const conflict = headerToken !== undefined && formToken !== undefined && headerToken !== formToken
  return {
    token: conflict ? undefined : (headerToken ?? formToken),
    conflict,
  }
}

/** Whether a request must be checked for a fresh context token. */
export function needsContextToken(ctx: {
  request: { method(): string; header(key: string): string | undefined }
}): boolean {
  return !isSafeMethod(ctx.request.method()) || ctx.request.header(CONTEXT_HEADER) !== undefined
}
