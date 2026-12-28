import { test } from '@japa/runner'
import { errors } from '../index.ts'
import { selectRouteGuard } from './helpers/select_route_guard.ts'

const route = (guards: string[]) => ({
  middleware: { all: () => [{ name: 'auth', args: [{ guards }] }] },
})
const effective = Object.freeze({
  web_effective: 'web',
  support_effective: 'web',
  api_effective: 'api',
})

test('route selection resolves same-raw effective aliases and raw token controls', ({ assert }) => {
  assert.deepEqual(
    selectRouteGuard({
      route: route(['web_effective', 'support_effective']),
      defaultGuard: 'web_effective',
      effectiveRawGuards: effective,
      registeredRawGuards: ['web', 'api'],
    }),
    { kind: 'effective', raw: 'web' }
  )
  assert.deepEqual(
    selectRouteGuard({
      route: route(['api']),
      defaultGuard: 'web_effective',
      effectiveRawGuards: effective,
      registeredRawGuards: ['web', 'api'],
    }),
    {
      kind: 'raw',
      raw: 'api',
    }
  )
  assert.deepEqual(
    selectRouteGuard({
      route: undefined,
      defaultGuard: 'web_effective',
      effectiveRawGuards: effective,
      registeredRawGuards: ['web', 'api'],
    }),
    {
      kind: 'none',
      raw: 'web',
    }
  )
})

test('route selection rejects mixed, ambiguous and unknown explicit guards', ({ assert }) => {
  for (const guards of [
    ['web_effective', 'api_effective'],
    ['web_effective', 'web'],
    ['web', 'api', 'web_effective'],
    ['unknown'],
  ]) {
    assert.throws(
      () =>
        selectRouteGuard({
          route: route(guards),
          defaultGuard: 'web_effective',
          effectiveRawGuards: effective,
          registeredRawGuards: ['web', 'api'],
        }),
      'Masquerade is unavailable'
    )
  }
  assert.deepEqual(
    selectRouteGuard({
      route: route(['web', 'api']),
      defaultGuard: 'web_effective',
      effectiveRawGuards: effective,
      registeredRawGuards: ['web', 'api'],
    }),
    { kind: 'ambiguous' }
  )
})

test('an unguarded route requires a primary raw guard', ({ assert }) => {
  assert.throws(
    () =>
      selectRouteGuard({
        route: undefined,
        defaultGuard: 'unknown',
        effectiveRawGuards: effective,
        registeredRawGuards: ['web', 'api'],
      }),
    errors.E_MASQUERADE_GUARD_WIRING
  )
})

test('empty auth options select the configured default in both forms', ({ assert }) => {
  for (const configured of [
    route([]),
    { middleware: { all: () => [{ name: 'auth', args: [[]] }] } },
  ]) {
    assert.deepEqual(
      selectRouteGuard({
        route: configured,
        defaultGuard: 'web_effective',
        effectiveRawGuards: effective,
        registeredRawGuards: ['web', 'api'],
      }),
      { kind: 'effective', raw: 'web' }
    )
  }
})

test('an auth middleware with malformed guard names fails closed', ({ assert }) => {
  assert.throws(
    () =>
      selectRouteGuard({
        route: { middleware: { all: () => [{ name: 'auth', args: [{ guards: [3] }] }] } },
        defaultGuard: 'web_effective',
        effectiveRawGuards: effective,
        registeredRawGuards: ['web', 'api'],
      }),
    errors.E_MASQUERADE_GUARD_WIRING
  )
  const unnamed = { middleware: { all: () => [{ name: 'shield' }, () => {}] } }
  assert.deepEqual(
    selectRouteGuard({
      route: unnamed,
      defaultGuard: 'web_effective',
      effectiveRawGuards: effective,
      registeredRawGuards: ['web', 'api'],
    }),
    {
      kind: 'none',
      raw: 'web',
    }
  )
})
