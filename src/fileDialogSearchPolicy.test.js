import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isReadableDialogDirectory,
  mapSearchResultToDialogDirectory,
  resolveCompanionBounds,
} from './fileDialogSearchPolicy.ts'

test('file results map to their parent while folder results map to themselves', () => {
  assert.equal(
    mapSearchResultToDialogDirectory('C:/work/report.docx', false, 'C:/work'),
    'C:\\work'
  )
  assert.equal(
    mapSearchResultToDialogDirectory('C:/work/archive/', true, 'C:/work'),
    'C:\\work\\archive'
  )
  assert.equal(mapSearchResultToDialogDirectory('C:/', true, ''), 'C:\\')
  assert.equal(mapSearchResultToDialogDirectory('C:/work', true, ''), 'C:\\work')
  assert.equal(
    mapSearchResultToDialogDirectory('\\\\server/share/', true, ''),
    '\\\\server\\share\\'
  )
  assert.equal(mapSearchResultToDialogDirectory('', false, 'C:/work'), null)
  assert.equal(mapSearchResultToDialogDirectory('relative/file.txt', false, 'relative'), null)
})

test('dialog directory recognition only accepts absolute Windows directory paths', () => {
  assert.equal(isReadableDialogDirectory('C:\\work'), true)
  assert.equal(isReadableDialogDirectory('\\\\server\\share'), true)
  assert.equal(isReadableDialogDirectory('report.docx'), false)
  assert.equal(isReadableDialogDirectory(null), false)
})

test('companion bounds stay inside the work area and move above a bottom-edge dialog', () => {
  assert.deepEqual(
    resolveCompanionBounds({
      dialog: { x: 150, y: 720, width: 500, height: 250 },
      workArea: { x: 0, y: 0, width: 800, height: 900 },
      companionWidth: 640,
      companionHeight: 240,
      margin: 8,
    }),
    { x: 80, y: 472, width: 640, height: 240 }
  )
})
