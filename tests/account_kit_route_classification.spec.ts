import { test } from '@japa/runner'
import { classifyAccountKitRoute } from '../src/integration/account_kit_route_classification.ts'

test.group('Account Kit route classification', () => {
  test('treats every Account Kit 0.17.2 POST proof route as managed', ({ assert }) => {
    for (const name of [
      'auth.passwordReset.inspect',
      'auth.passwordReset.complete',
      'auth.magicLink.inspect',
      'auth.magicLink.complete',
      'auth.emailVerification.inspect',
      'auth.emailVerification.complete',
      'auth.invitation.inspect',
      'auth.invitation.accept',
      'auth.emailChange.inspect',
      'auth.emailChange.complete',
    ])
      assert.equal(classifyAccountKitRoute(`accountKit.${name}`), 'managed', name)
  })

  test('exempts only credential revoke and CSRF and leaves other names to the host', ({
    assert,
  }) => {
    assert.equal(classifyAccountKitRoute('accountKit.account.credential.revoke'), 'exempt')
    assert.equal(classifyAccountKitRoute('accountKit.auth.csrf'), 'exempt')
    assert.equal(classifyAccountKitRoute('auth.passwordReset.inspect'), 'host')
    assert.equal(classifyAccountKitRoute(undefined), 'host')
  })
})
