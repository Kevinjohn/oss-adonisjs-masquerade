import { test } from '@japa/runner'
import { errorCode, fixture } from './helpers/core.ts'
test.group('example control validation', () => {
  const controls = Promise.all([
    import(
      new URL('../examples/inertia-react/app/services/support_control_input.ts', import.meta.url)
        .href
    ),
    import(
      new URL('../examples/inertia-vue/app/services/support_control_input.ts', import.meta.url).href
    ),
    import(
      new URL('../examples/inertia-react/app/validators/support_control.ts', import.meta.url).href
    ),
    import(
      new URL('../examples/inertia-vue/app/validators/support_control.ts', import.meta.url).href
    ),
  ])

  test('preserves canonical input and rejects unknown controls after validation', async ({
    assert,
  }) => {
    const [
      { controlInput: reactControlInput },
      { controlInput: vueControlInput },
      { supportControlValidator: reactControlValidator },
      { supportControlValidator: vueControlValidator },
    ] = await controls
    for (const [validator, parse] of [
      [reactControlValidator, reactControlInput],
      [vueControlValidator, vueControlInput],
    ] as const) {
      const input = await validator.validate({
        targetId: 'customer',
        reason: 'Support',
        _masqueradeContext: 'original',
      })
      assert.deepEqual(parse(input, undefined, 'start'), {
        targetId: 'customer',
        reason: 'Support',
        expectedContext: 'original',
        ...(parse === vueControlInput ? { access: undefined } : {}),
      })
      const invalid = await validator.validate({ ...input, role: 'admin' })
      assert.deepEqual(parse(invalid, undefined, 'start'), { __invalidHttpInput: true })
    }
  })

  test('retains mismatched submitted tokens as a rejected context', async ({ assert }) => {
    const [
      { controlInput: reactControlInput },
      { controlInput: vueControlInput },
      { supportControlValidator: reactControlValidator },
      { supportControlValidator: vueControlValidator },
    ] = await controls
    for (const [validator, parse] of [
      [reactControlValidator, reactControlInput],
      [vueControlValidator, vueControlInput],
    ] as const) {
      const f = fixture()
      const service = await f.create()
      const idle = await service.status({})
      const active = await f.start(service)
      const input = await validator.validate({ _masqueradeContext: idle.contextToken })
      const stop = parse(input, active.contextToken, 'stop')

      assert.equal(await errorCode(() => service.stop({}, stop)), 'E_MASQUERADE_CONTEXT_CHANGED')
      assert.equal(f.store.events.at(-1)?.kind, 'stop_denied')
      assert.equal(f.store.events.at(-1)?.outcomeCode, 'E_MASQUERADE_CONTEXT_CHANGED')
      assert.deepEqual(await service.status({}), active)
    }
  })

  test('preserves explicit null controls for canonical validation and token matching', async ({
    assert,
  }) => {
    const [
      { controlInput: reactControlInput },
      { controlInput: vueControlInput },
      { supportControlValidator: reactControlValidator },
      { supportControlValidator: vueControlValidator },
    ] = await controls
    for (const [validator, parse] of [
      [reactControlValidator, reactControlInput],
      [vueControlValidator, vueControlInput],
    ] as const) {
      const f = fixture()
      const service = await f.create()
      const idle = await service.status({})
      const body = await validator.validate({
        targetId: 'b',
        reason: 'Support',
        access: null,
        _masqueradeContext: idle.contextToken,
      })
      assert.isNull(body.access)
      const input = parse(body, undefined, 'start')
      assert.isNull(input.access)
      assert.equal(await errorCode(() => service.start({}, input)), 'E_MASQUERADE_INVALID_INPUT')
      assert.equal(f.store.events.at(-1)?.outcomeCode, 'E_MASQUERADE_INVALID_INPUT')

      const invalidToken = await validator.validate({ _masqueradeContext: null })
      assert.isNull(invalidToken._masqueradeContext)
      const stop = parse(invalidToken, idle.contextToken, 'stop')
      assert.equal(await errorCode(() => service.stop({}, stop)), 'E_MASQUERADE_CONTEXT_CHANGED')
      assert.equal(f.store.events.at(-1)?.outcomeCode, 'E_MASQUERADE_CONTEXT_CHANGED')

      const missing = parse(invalidToken, undefined, 'stop')
      const malformed = parse(
        await validator.validate({ _masqueradeContext: 'not-a-context-token' }),
        undefined,
        'stop'
      )
      for (const rejected of [missing, malformed]) {
        assert.equal(
          await errorCode(() => service.stop({}, rejected)),
          'E_MASQUERADE_CONTEXT_REQUIRED'
        )
        assert.equal(f.store.events.at(-1)?.outcomeCode, 'E_MASQUERADE_CONTEXT_REQUIRED')
      }

      const omitted = parse(await validator.validate({}), idle.contextToken, 'stop')
      assert.deepEqual(await service.stop({}, omitted), idle)
      assert.equal(f.store.events.at(-1)?.kind, 'control_noop')
    }
  })

  test('validates both email preference choices and rejects other values', async ({ assert }) => {
    const { preferenceValidator } = await import(
      new URL('../examples/native-session/app/validators/preference.ts', import.meta.url).href
    )
    for (const emailUpdates of ['0', '1']) {
      const [error, data] = await preferenceValidator.tryValidate({ emailUpdates })
      assert.isNull(error)
      assert.equal(data?.emailUpdates, emailUpdates)
    }
    for (const emailUpdates of [undefined, true, 1, 'yes', ['1']]) {
      const [error] = await preferenceValidator.tryValidate({ emailUpdates })
      assert.isNotNull(error)
    }
  })
})
