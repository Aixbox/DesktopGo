import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isReadableDialogDirectory,
  mapSearchResultToDialogDirectory,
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
  assert.equal(mapSearchResultToDialogDirectory('relative/file.txt', false, 'C:/work'), null)
  assert.equal(mapSearchResultToDialogDirectory('C:', true, ''), null)
  assert.equal(mapSearchResultToDialogDirectory('C:/report.txt', false, 'C:/'), 'C:\\')
})

test('dialog directory recognition only accepts absolute Windows directory paths', () => {
  assert.equal(isReadableDialogDirectory('C:\\work'), true)
  assert.equal(isReadableDialogDirectory('\\\\server\\share'), true)
  assert.equal(isReadableDialogDirectory('report.docx'), false)
  assert.equal(isReadableDialogDirectory('\\\\server'), false)
  assert.equal(isReadableDialogDirectory('\\\\.\\pipe\\demo'), false)
  assert.equal(isReadableDialogDirectory('\\\\?\\C:\\work'), false)
  assert.equal(isReadableDialogDirectory(null), false)
})
