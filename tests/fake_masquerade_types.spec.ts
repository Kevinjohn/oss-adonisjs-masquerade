import { test } from '@japa/runner'
import type { MasqueradeFake, MasqueradeOverrides } from '../src/types.ts'
import type * as testing from '../src/testing/main.ts'
import type * as root from '../index.ts'
import { fakeMasquerade } from '../src/testing/main.ts'

test('testing types are defined in the types entry and re-exported by testing', ({
  expectTypeOf,
}) => {
  expectTypeOf<testing.MasqueradeFake>().toEqualTypeOf<MasqueradeFake>()
  expectTypeOf<testing.MasqueradeOverrides>().toEqualTypeOf<MasqueradeOverrides>()
  expectTypeOf<root.MasqueradeFake>().toEqualTypeOf<MasqueradeFake>()
  expectTypeOf<root.MasqueradeOverrides>().toEqualTypeOf<MasqueradeOverrides>()
  expectTypeOf(fakeMasquerade).parameter(1).toEqualTypeOf<MasqueradeOverrides>()
  expectTypeOf(fakeMasquerade).returns.toEqualTypeOf<Promise<MasqueradeFake>>()
})
