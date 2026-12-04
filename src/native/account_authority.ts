import type { SessionGuardUser } from '@adonisjs/auth/types/session'
import type { SessionAuthorityOptions } from '../types.ts'
import type { NativeAuthority, Subject } from '../types.ts'
import { E_MASQUERADE_AUTHORITY_FAILED } from '../errors.ts'
import { isBoundedString } from '../bounded_string.ts'

export function buildSubject<User>(
  user: User,
  identifier: unknown,
  incarnation: 'id' | ((user: User) => string)
): Subject<User> {
  if (
    typeof identifier !== 'string' &&
    typeof identifier !== 'bigint' &&
    !(typeof identifier === 'number' && Number.isSafeInteger(identifier))
  )
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  const id = String(identifier)
  const accountIncarnation = incarnation === 'id' ? id : incarnation(user)
  if (!isBoundedString(id, 255) || !isBoundedString(accountIncarnation, 128))
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  return { id, incarnation: accountIncarnation, user }
}

/**
 * PostgreSQL invalid text representation (22P02) and numeric value out of range (22003): no row
 * can have that key, so the lookup means "no account", not an outage.
 */
const UNREPRESENTABLE_KEY_CODES: ReadonlySet<unknown> = new Set(['22P02', '22003'])

function isUnrepresentableKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    UNREPRESENTABLE_KEY_CODES.has((error as { code?: unknown }).code)
  )
}

export class AccountAuthority<User> implements NativeAuthority<User> {
  declare readonly namespace: string
  declare readonly guard: string
  declare readonly incarnation: 'id' | ((user: User) => string)
  declare readonly inspectAccount: NativeAuthority<User>['inspectAccount']
  declare readonly inspectAccountInTransaction?: NativeAuthority<User>['inspectAccountInTransaction']
  #provider: SessionAuthorityOptions<User>['provider']
  #isActive: SessionAuthorityOptions<User>['isActive']
  #securityStamp: SessionAuthorityOptions<User>['securityStamp']

  constructor(
    options: SessionAuthorityOptions<User>,
    guard: string,
    provider: SessionAuthorityOptions<User>['provider']
  ) {
    this.namespace = options.namespace
    this.guard = guard
    this.incarnation = options.incarnation === 'id' ? 'id' : options.incarnation.bind(options)
    this.#securityStamp = options.securityStamp.bind(options)
    this.#provider = provider
    this.#isActive = options.isActive.bind(options)
    this.inspectAccount = this.#inspectAccount.bind(this)
    if (options.findByIdInTransaction) {
      const findById = options.findByIdInTransaction.bind(options)
      this.inspectAccountInTransaction = async (id, transaction) => {
        const user = await findById(id, transaction)
        if (user === null) return null
        const account = await this.#provider.createUserForGuard(user)
        return this.#snapshot(account, transaction)
      }
    }
    Object.freeze(this)
  }

  async #inspectAccount(id: string) {
    let account: SessionGuardUser<User> | null
    try {
      account = await this.#provider.findById(id)
    } catch (error) {
      if (isUnrepresentableKey(error)) return null
      throw error
    }
    if (!account) return null
    return this.#snapshot(account)
  }

  async #snapshot(account: SessionGuardUser<User>, ...scope: [transaction?: unknown]) {
    const user = account.getOriginal()
    const active = await this.#isActive(user, ...scope)
    if (typeof active !== 'boolean') throw new E_MASQUERADE_AUTHORITY_FAILED()
    return {
      subject: buildSubject(user, account.getId(), this.incarnation),
      active,
      securityStamp: await this.#securityStamp(user, ...scope),
    }
  }
}
