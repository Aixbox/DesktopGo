import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  buildDroppedCreateInput,
  chooseDroppedFileMove,
  getDroppedMoveDestination,
  needsDroppedMoveChoice,
  reviewDroppedFile,
} from './droppedFileMove.ts'

const sourcePath = 'C:\\Temp\\sample.exe'
const draft = {
  entryKind: 'app',
  displayName: 'sample',
  targetPath: sourcePath,
  launchArguments: '--flag',
  workingDirectory: '',
  customIconPath: '',
}
const review = {
  sourcePath,
  targetPath: 'D:\\DesktopGo\\Imported Files\\sample.exe',
  requiresConfirmation: true,
  reason: 'program',
  allowed: true,
}

test('standalone drops plan a move without asking for a separate choice', async t => {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    globalThis.window = previousWindow
  })
  mockIPC((command, { path }) => {
    assert.equal(command, 'review_dropped_file_move')
    return {
      sourcePath: path,
      targetPath: path.replace('C:\\Temp\\sample.', 'D:\\DesktopGo\\Imported Files\\sample (2).'),
      requiresConfirmation: false,
      reason: 'standalone',
      allowed: true,
    }
  })

  for (const extension of ['lnk', 'url', 'docx', 'xlsx', 'pdf']) {
    const path = `C:\\Temp\\sample.${extension}`
    const entry = { ...draft, targetPath: path }
    const movePlan = await reviewDroppedFile(path)
    const dropped = { ...entry, key: path, movePlan }
    const destination = `D:\\DesktopGo\\Imported Files\\sample (2).${extension}`
    assert.equal(needsDroppedMoveChoice(dropped), false)
    assert.equal(getDroppedMoveDestination(dropped), destination)
    assert.equal(dropped.targetPath, path)
    assert.deepEqual(buildDroppedCreateInput(entry, path, movePlan), {
      ...entry,
      moveSourceFile: true,
      sourceMoveConfirmed: false,
      sourceMoveDestination: destination,
    })
  }
})

test('dangerous drops require a choice before importing and carry the reviewed destination', () => {
  const pending = {
    key: sourcePath,
    ...draft,
    movePlan: { kind: 'review', review, choice: 'pending' },
  }
  assert.equal(needsDroppedMoveChoice(pending), true)
  assert.equal(getDroppedMoveDestination(pending), undefined)
  assert.deepEqual(buildDroppedCreateInput(draft, sourcePath, pending.movePlan), draft)

  const movePlan = chooseDroppedFileMove(pending.movePlan, 'move')
  const confirmed = { ...pending, movePlan }
  assert.equal(needsDroppedMoveChoice(confirmed), false)
  assert.equal(getDroppedMoveDestination(confirmed), review.targetPath)
  assert.equal(confirmed.targetPath, sourcePath)
  assert.deepEqual(buildDroppedCreateInput(draft, sourcePath, movePlan), {
    ...draft,
    moveSourceFile: true,
    sourceMoveConfirmed: true,
    sourceMoveDestination: review.targetPath,
  })
})

test('ordinary import keeps the selected target and has no move destination', () => {
  const move = { kind: 'review', review, choice: 'move' }
  const keep = chooseDroppedFileMove(move, 'keep')
  for (const [entry, movePlan] of [
    [draft, undefined],
    [draft, keep],
    [{ ...draft, targetPath: 'C:\\Other\\sample.exe' }, move],
    [{ ...draft, targetPath: review.targetPath }, move],
    [{ ...draft, entryKind: 'website', targetPath: 'https://example.com' }, move],
  ]) {
    assert.equal(getDroppedMoveDestination({ ...entry, key: sourcePath, movePlan }), undefined)
    assert.deepEqual(buildDroppedCreateInput(entry, sourcePath, movePlan), entry)
  }
})

test('blocked moves can be resolved by keeping the source for normal import', () => {
  const blocked = {
    kind: 'blocked',
    sourcePath,
    error: 'Destination is read only',
    choice: 'pending',
  }
  const pending = { key: sourcePath, ...draft, movePlan: blocked }
  assert.equal(needsDroppedMoveChoice(pending), true)
  assert.equal(getDroppedMoveDestination(pending), undefined)
  const keep = chooseDroppedFileMove(blocked, 'keep')
  assert.equal(needsDroppedMoveChoice({ ...pending, movePlan: keep }), false)
  assert.equal(getDroppedMoveDestination({ ...pending, movePlan: keep }), undefined)
  assert.deepEqual(buildDroppedCreateInput(draft, sourcePath, keep), draft)
})
