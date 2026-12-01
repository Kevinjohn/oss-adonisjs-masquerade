import { requireContext } from './context_token.ts'
import { E_MASQUERADE_CONTEXT_CHANGED, E_MASQUERADE_INVALID_INPUT } from './errors.ts'

const parsedControl = Symbol('masquerade.control.parsed')

export type ControlToken =
  { kind: 'provided'; value: unknown } | { kind: 'missing' } | { kind: 'conflicting' }

type ControlParse = { kind: 'invalid' } | { kind: 'parsed'; token: ControlToken }

export type ParsedControlInput = Record<string, unknown> & { [parsedControl]: ControlParse }

/** Keep parsed fields available to service adapters and record the transport result separately. */
export function controlInput(
  parse: ControlParse,
  fields: Record<string, unknown> = {}
): ParsedControlInput {
  if (parse.kind === 'parsed' && parse.token.kind === 'provided')
    fields.expectedContext = parse.token.value
  return Object.defineProperty(fields, parsedControl, { value: parse }) as ParsedControlInput
}

/** Check raw control keys, leaving individual values unvalidated for the ordered service checks. */
export function requireControlFields(
  input: unknown,
  allowed: readonly string[]
): {
  fields: Record<string, unknown>
  token: ControlToken
} {
  if (!input) throw new E_MASQUERADE_INVALID_INPUT()
  if (typeof input === 'object' && Object.hasOwn(input, parsedControl)) {
    const fields = input as ParsedControlInput
    const parse = fields[parsedControl]
    if (parse.kind === 'invalid') throw new E_MASQUERADE_INVALID_INPUT()
    return { fields, token: parse.token }
  }
  // Match the existing Object.keys/property-access semantics for malformed direct callers.
  const fields: Record<string, unknown> = Object(input)
  if (Object.keys(fields).some((key) => !allowed.includes(key)))
    throw new E_MASQUERADE_INVALID_INPUT()
  return { fields, token: { kind: 'provided', value: fields.expectedContext } }
}

/** Compare the expected token after projecting any audit fields the service needs. */
export function requireControlToken(token: ControlToken, current: string): void {
  if (token.kind === 'conflicting') throw new E_MASQUERADE_CONTEXT_CHANGED()
  requireContext(token.kind === 'provided' ? token.value : undefined, current)
}
