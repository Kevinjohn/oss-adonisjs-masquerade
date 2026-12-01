import type { HttpContext } from '@adonisjs/core/http'

import { controlInput } from '../control_fields.ts'
import type { ControlToken, ParsedControlInput } from '../control_fields.ts'

const BODY_LIMIT = 8 * 1024

/** Options for the control input parsers. */
type ControlInputOptions = {
  /** Accept only an `application/x-www-form-urlencoded` body. */
  formOnly?: boolean
}

/** Parse start fields for the service's validation and audit boundary. */
export function parseStartControl(
  ctx: HttpContext,
  { formOnly = false }: ControlInputOptions = {}
): ParsedControlInput {
  const body = readControlBody(ctx)
  if (!body || (formOnly && !isForm(ctx)) || !isWithinBodyLimit(ctx))
    return controlInput({ kind: 'invalid' })
  if (
    Object.keys(body).some(
      (key) =>
        ![
          'targetId',
          'reason',
          'durationSeconds',
          'access',
          '_masqueradeContext',
          '_csrf',
        ].includes(key)
    )
  )
    return controlInput({ kind: 'invalid' })
  const durationSeconds = coerceFormDuration(ctx, body.durationSeconds)
  // The body parser turns blank form fields into null; a blank optional field takes its default.
  // JSON null stays explicit input, which core validation rejects.
  const isAbsentControlValue = (value: unknown) =>
    value === undefined || (value === null && isForm(ctx))
  return controlInput(
    { kind: 'parsed', token: resolveControlToken(ctx, body) },
    {
      targetId: body.targetId,
      reason: body.reason,
      ...(isAbsentControlValue(body.access) ? {} : { access: body.access }),
      ...(isAbsentControlValue(body.durationSeconds) ? {} : { durationSeconds }),
    }
  )
}

/** Parse stop fields for the service's validation and audit boundary. */
export function parseStopControl(
  ctx: HttpContext,
  { formOnly = false }: ControlInputOptions = {}
): ParsedControlInput {
  const body = readControlBody(ctx)
  if (!body || (formOnly && !isForm(ctx)) || !isWithinBodyLimit(ctx))
    return controlInput({ kind: 'invalid' })
  if (Object.keys(body).some((key) => !['_masqueradeContext', '_csrf'].includes(key)))
    return controlInput({ kind: 'invalid' })
  return controlInput({ kind: 'parsed', token: resolveControlToken(ctx, body) })
}

function isWithinBodyLimit(ctx: HttpContext): boolean {
  const raw = ctx.request.raw()
  const contentLength = ctx.request.header('content-length')
  const contentType = ctx.request.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  const supportedType =
    contentType === 'application/json' || contentType === 'application/x-www-form-urlencoded'
  if (contentType === 'multipart/form-data') return false
  if (raw !== null) return supportedType && Buffer.byteLength(raw, 'utf8') <= BODY_LIMIT

  const body = ctx.request.body()
  const empty = body && typeof body === 'object' && Object.keys(body).length === 0
  // Native hasBody() also returns true with Content-Length: 0. Explicit zero framing is empty;
  // chunked/unknown framing must never turn an unparsed payload into an accepted empty stop.
  const zeroLength = contentLength === '0' && ctx.request.header('transfer-encoding') === undefined
  return Boolean(empty && (zeroLength || (!ctx.request.hasBody() && contentLength === undefined)))
}

function isForm(ctx: HttpContext): boolean {
  const contentType = ctx.request.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  return contentType === 'application/x-www-form-urlencoded'
}

/** Form parsers expose numbers as strings; accept only canonical safe integer strings. */
function coerceFormDuration(ctx: HttpContext, value: unknown): unknown {
  if (!isForm(ctx) || typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value))
    // Preserve noncanonical and JSON values so core runtime validation rejects them unchanged.
    return value
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : value
}

function readControlBody(ctx: HttpContext): Record<string, unknown> | null {
  const body = ctx.request.body()
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null
}

function resolveControlToken(ctx: HttpContext, body: Record<string, unknown>): ControlToken {
  const header = ctx.request.header('X-Masquerade-Context')
  const hidden = body._masqueradeContext
  if (header !== undefined && hidden !== undefined && header !== hidden)
    return { kind: 'conflicting' }
  const token = header ?? hidden
  return typeof token === 'string' ? { kind: 'provided', value: token } : { kind: 'missing' }
}
