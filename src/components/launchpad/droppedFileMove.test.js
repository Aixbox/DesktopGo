import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  buildDroppedCreateInput,
  chooseDroppedFileMove,
  getDroppedDisplayName,
  getDroppedMoveConflict,
  getDroppedMoveDestination,
  needsDroppedMoveChoice,
  needsDroppedMoveResolution,
  refreshDroppedFile,
  reviewDroppedFile,
  submitSingleDroppedEntry,
  validateDroppedMoveName,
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
  conflictingName: null,
  isDirectory: false,
}

test('a submit-time collision pauses the single draft for rename and requires another create', async t => {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    globalThis.window = previousWindow
  })
  const movePlan = { kind: 'review', review, choice: 'move' }
  const edited = {
    ...draft,
    displayName: 'Custom title',
    displayNameCustomized: true,
    iconText: 'T',
  }
  const renamedPath = 'D:\\DesktopGo\\Imported Files\\renamed.exe'
  const inputs = []
  let reviewOverride
  mockIPC((command, { path, fileName, input }) => {
    if (command === 'create_icon_entry') {
      inputs.push(input)
      if (input.sourceMoveDestination === renamedPath) {
        return { imported_count: 1, duplicate_count: 0, invalid_count: 0 }
      }
      throw 'destination became occupied'
    }
    assert.equal(command, 'review_dropped_file_move')
    assert.equal(path, sourcePath)
    if (reviewOverride) return reviewOverride()
    return fileName === 'renamed.exe'
      ? { ...review, targetPath: renamedPath }
      : {
          ...review,
          targetPath: review.targetPath.replace('.exe', ' (2).exe'),
          conflictingName: 'sample.exe',
        }
  })

  const first = await submitSingleDroppedEntry(edited, { key: sourcePath, movePlan })
  assert.equal(first.kind, 'rename')
  const confirmed = await validateDroppedMoveName(sourcePath, first.movePlan.review, 'renamed.exe')
  assert.equal(inputs.length, 1)
  const renamed = { ...first.movePlan, review: confirmed }
  assert.equal(
    getDroppedMoveDestination({ ...edited, key: sourcePath, movePlan: renamed }),
    renamedPath
  )
  assert.equal(getDroppedDisplayName({ ...draft, key: sourcePath, movePlan: renamed }), 'renamed')
  const second = await submitSingleDroppedEntry(edited, { key: sourcePath, movePlan: renamed })
  assert.equal(second.kind, 'created')
  assert.deepEqual(inputs[1], { ...inputs[0], sourceMoveDestination: renamedPath })

  reviewOverride = () => ({
    ...review,
    reason: 'directory',
    isDirectory: true,
    conflictingName: 'sample.exe',
  })
  const changedRisk = await submitSingleDroppedEntry(edited, { key: sourcePath, movePlan })
  assert.equal(changedRisk.kind, 'failed')
  assert.equal(changedRisk.movePlan.choice, 'pending')
  reviewOverride = () => {
    throw 'source path is missing'
  }
  const missing = await submitSingleDroppedEntry(edited, { key: sourcePath, movePlan })
  assert.equal(missing.kind, 'failed')
  assert.equal(missing.movePlan.kind, 'blocked')
})

test('a published folder with incomplete cleanup needs recovery, not another automatic rename', async t => {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    globalThis.window = previousWindow
  })
  const folder = {
    ...review,
    isDirectory: true,
    reason: 'directory',
    sourcePath: 'C:\\Desktop\\新建文件夹',
    targetPath: 'D:\\Imported Files\\资料',
  }
  const calls = []
  const folderRecovery = `请检查 ${folder.sourcePath} 和 ${folder.targetPath}`
  mockIPC(command => {
    calls.push(command)
    throw { folderRecovery }
  })
  const outcome = await submitSingleDroppedEntry(
    { ...draft, targetPath: folder.sourcePath },
    { key: folder.sourcePath, movePlan: { kind: 'review', review: folder, choice: 'move' } }
  )
  assert.deepEqual(calls, ['create_icon_entry'])
  assert.equal(outcome.kind, 'failed')
  assert.equal(outcome.error, folderRecovery)
  assert.equal(outcome.movePlan.kind, 'blocked')
  assert.equal(outcome.movePlan.choice, 'pending')
  assert.equal(outcome.movePlan.fileName, '资料')
})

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
      targetPath: path.replace('C:\\Temp\\sample.', 'D:\\DesktopGo\\Imported Files\\sample.'),
      requiresConfirmation: false,
      reason: 'standalone',
      allowed: true,
      conflictingName: null,
      isDirectory: false,
    }
  })

  for (const extension of ['lnk', 'url', 'docx', 'xlsx', 'pdf']) {
    const path = `C:\\Temp\\sample.${extension}`
    const entry = { ...draft, targetPath: path }
    const movePlan = await reviewDroppedFile(path)
    const dropped = { ...entry, key: path, movePlan }
    const destination = `D:\\DesktopGo\\Imported Files\\sample.${extension}`
    assert.equal(needsDroppedMoveChoice(dropped), false)
    assert.equal(getDroppedMoveDestination(dropped), destination)
    assert.equal(dropped.targetPath, path)
    assert.deepEqual(buildDroppedCreateInput(entry, path, movePlan), {
      ...entry,
      moveSourceFile: true,
      sourceMoveConfirmed: false,
      sourceMoveConfirmationReason: '',
      sourceMoveDestination: destination,
    })
  }
})

test('an actual conflict requires a name and previews the confirmed path and automatic title', async t => {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    globalThis.window = previousWindow
  })
  const source = 'C:\\Temp\\sample.pdf'
  const directory = 'D:\\Imported Files'
  const collision = {
    ...review,
    sourcePath: source,
    targetPath: `${directory}\\sample (2).pdf`,
    conflictingName: 'sample.pdf',
    requiresConfirmation: false,
    reason: 'standalone',
  }
  mockIPC((command, { path, fileName }) => {
    assert.equal(command, 'review_dropped_file_move')
    assert.equal(path, source)
    if (!fileName) return collision
    if (fileName === 'renamed.pdf') {
      return { ...collision, targetPath: `${directory}\\renamed.pdf`, conflictingName: null }
    }
    if (fileName === 'changed.pdf') {
      return { ...collision, requiresConfirmation: true, reason: 'directory', isDirectory: true }
    }
    assert.equal(fileName, 'second.pdf')
    return { ...collision, targetPath: `${directory}\\second (2).pdf`, conflictingName: fileName }
  })
  const pending = {
    ...draft,
    key: source,
    targetPath: source,
    movePlan: await reviewDroppedFile(source),
  }
  assert.equal(needsDroppedMoveResolution(pending), true)
  assert.equal(getDroppedMoveConflict(pending).targetPath, collision.targetPath)
  assert.equal(getDroppedMoveDestination(pending), undefined)
  assert.throws(() => buildDroppedCreateInput(pending, source, pending.movePlan))
  assert.equal(needsDroppedMoveResolution({ ...pending, selected: false }), false)
  const keep = chooseDroppedFileMove(pending.movePlan, 'keep')
  assert.equal(needsDroppedMoveResolution({ ...pending, movePlan: keep }), false)
  assert.equal(buildDroppedCreateInput(pending, source, keep), pending)

  const renamed = await validateDroppedMoveName(source, collision, 'renamed.pdf')
  const confirmed = { ...pending, movePlan: { ...pending.movePlan, review: renamed } }
  assert.equal(needsDroppedMoveResolution(confirmed), false)
  assert.equal(getDroppedMoveDestination(confirmed), `${directory}\\renamed.pdf`)
  assert.equal(getDroppedDisplayName(confirmed), 'renamed')
  const customized = {
    ...confirmed,
    displayName: 'My title',
    displayNameCustomized: true,
    iconColor: 'ocean',
  }
  const input = buildDroppedCreateInput(customized, source, customized.movePlan)
  assert.equal(input.displayName, 'My title')
  assert.equal(input.iconColor, 'ocean')
  assert.equal(input.launchArguments, '--flag')
  assert.equal(input.targetPath, source)
  assert.equal(input.sourceMoveDestination, `${directory}\\renamed.pdf`)

  const conflicting = await validateDroppedMoveName(source, collision, 'second.pdf')
  assert.equal(conflicting.conflictingName, 'second.pdf')
  await assert.rejects(validateDroppedMoveName(source, collision, 'changed.pdf'), /移动风险已变更/)
  const refreshed = await refreshDroppedFile(source, {
    ...pending.movePlan,
    review: { ...collision, targetPath: `${directory}\\second.pdf`, conflictingName: null },
  })
  assert.equal(needsDroppedMoveResolution({ ...pending, movePlan: refreshed }), true)
  assert.equal(refreshed.review.conflictingName, 'second.pdf')
})

test('dangerous drops require a choice before importing and carry the reviewed destination', () => {
  const pending = {
    key: sourcePath,
    ...draft,
    movePlan: { kind: 'review', review, choice: 'pending' },
  }
  assert.equal(needsDroppedMoveChoice(pending), true)
  assert.equal(getDroppedMoveDestination(pending), undefined)
  assert.throws(() => buildDroppedCreateInput(draft, sourcePath, pending.movePlan))

  const movePlan = chooseDroppedFileMove(pending.movePlan, 'move')
  const confirmed = { ...pending, movePlan }
  assert.equal(needsDroppedMoveChoice(confirmed), false)
  assert.equal(getDroppedMoveDestination(confirmed), review.targetPath)
  assert.equal(confirmed.targetPath, sourcePath)
  assert.deepEqual(buildDroppedCreateInput(draft, sourcePath, movePlan), {
    ...draft,
    moveSourceFile: true,
    sourceMoveConfirmed: true,
    sourceMoveConfirmationReason: 'program',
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
