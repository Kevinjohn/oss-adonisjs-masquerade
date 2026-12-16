import { test } from '@japa/runner'
import PruneCommand from '../commands/prune.ts'
import StatusCommand from '../commands/status.ts'
import StopCommand from '../commands/stop.ts'
import { E_MASQUERADE_UNAVAILABLE } from '../src/errors.ts'

for (const Command of [PruneCommand, StatusCommand, StopCommand]) {
  test(`${Command.commandName} leaves the logger untouched for unhandled outcomes`, ({
    assert,
  }) => {
    for (const error of [undefined, new Error('unrelated'), new E_MASQUERADE_UNAVAILABLE()]) {
      const handled = Command.prototype.completed.call({
        error,
        get logger() {
          throw new Error('Unexpected logger access')
        },
      })
      assert.isFalse(handled)
    }
  })
}
