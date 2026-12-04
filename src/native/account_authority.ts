import type { SessionGuardUser } from '@adonisjs/auth/types/session'
import type { SessionAuthorityOptions } from '../types.ts'
import type { NativeAuthority, Subject } from '../types.ts'
import { E_MASQUERADE_AUTHORITY_FAILED } from '../errors.ts'
import { isBoundedString } from '../bounded_string.ts'
import { ACTOR_ID_MAX_BYTES, INCARNATION_MAX_BYTES } from '../mode_limits.ts'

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
  if (
    !isBoundedString(id, ACTOR_ID_MAX_BYTES) ||
    !isBoundedString(accountIncarnation, INCARNATION_MAX_BYTES)
  )
    throw new E_MASQUERADE_AUTHORITY_FAILED()
  return { id, incarnation: accountIncarnation, user }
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
    const account = await this.#provider.findById(id)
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
