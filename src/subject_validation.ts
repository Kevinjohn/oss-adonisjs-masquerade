import { E_MASQUERADE_AUTHORITY_FAILED } from './errors.ts'
import { isBoundedString } from './bounded_string.ts'
import type { Subject, NativeAuthority } from './types.ts'
import { ACTOR_ID_MAX_BYTES, INCARNATION_MAX_BYTES } from './mode_limits.ts'

export function requireValidSubject<User>(
  subject: Subject<User>,
  authority: NativeAuthority<User>
): Subject<User> {
  if (
    !subject ||
    !isBoundedString(subject.id, ACTOR_ID_MAX_BYTES) ||
    !isBoundedString(subject.incarnation, INCARNATION_MAX_BYTES)
  )
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  const incarnation =
    authority.incarnation === 'id' ? subject.id : authority.incarnation(subject.user)
  if (!isBoundedString(incarnation, INCARNATION_MAX_BYTES) || incarnation !== subject.incarnation)
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  return subject
}
