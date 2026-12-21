import assert from 'node:assert/strict'
import test from 'node:test'
import { describeOperation } from './operationLog.ts'
import { operationLogMessages } from '../../lib/i18n/operationLogMessages.ts'

const en = message => operationLogMessages[message]
const deletion = (source, saved = true) =>
  describeOperation({ action: 'delete', source, saved }, en)

test('library commit and filesystem results are independent', () => {
  assert.equal(deletion('kept').result, 'Removed from library · Source file left untouched')
  assert.match(
    deletion('managedRemoved').result,
    /Managed shortcut deleted, source file left untouched/
  )
  assert.deepEqual(deletion('recycled', false), {
    label: 'Delete icon',
    result: 'Library removal failed · Source file moved to the Recycle Bin',
    warning: true,
  })
  assert.equal(
    deletion('recycleFailed').result,
    'Removed from library · Failed to recycle source file'
  )
  for (const source of ['missing', 'skipped', 'unconfirmed', 'recycleFailed']) {
    assert.doesNotMatch(deletion(source).result, /moved to the Recycle Bin/)
  }
  assert.equal(deletion('unconfirmed').warning, true)
})
