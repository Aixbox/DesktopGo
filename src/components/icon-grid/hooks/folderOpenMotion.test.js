import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

function harness() {
  let state
  const exports = {}
  const source = readFileSync(new URL('./useFolderOpenMotion.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  runInNewContext(code, {
    exports,
    require: () => ({
      useState(initial) {
        state ??= initial()
        return [
          state,
          next => {
            state = typeof next === 'function' ? next(state) : next
          },
        ]
      },
    }),
  })
  return () => exports.useFolderOpenMotion()
}

test('closing during entry immediately releases the active folder and retains its return target', () => {
  const render = harness()
  render().setOpenFolderId('a')
  render().closeFolderWithAnimation()
  assert.equal(render().openFolderId, null)
  assert.deepEqual([...render().activeFolderSharedLayoutIds], ['a'])
  render().releaseExitedFolders()
  assert.equal(render().activeFolderSharedLayoutIds.size, 0)
})

test('a closing folder and a newly opened folder retain separate destinations until exit completes', () => {
  const render = harness()
  render().setOpenFolderId('a')
  render().closeFolderWithAnimation()
  render().setOpenFolderId('b')
  assert.equal(render().openFolderId, 'b')
  assert.deepEqual([...render().activeFolderSharedLayoutIds], ['a', 'b'])
  render().releaseExitedFolders()
  assert.equal(render().openFolderId, 'b')
  assert.deepEqual([...render().activeFolderSharedLayoutIds], ['b'])
})

test('reopening during exit and a stale completion keep the reopened target registered', () => {
  const render = harness()
  render().setOpenFolderId('a')
  const finishEarlierExit = render().releaseExitedFolders
  render().closeFolderWithAnimation()
  render().setOpenFolderId('a')
  finishEarlierExit()
  assert.equal(render().openFolderId, 'a')
  assert.deepEqual([...render().activeFolderSharedLayoutIds], ['a'])
  render().setOpenFolderId(current => (current === 'a' ? 'b' : null))
  assert.equal(render().openFolderId, 'b')
})

test('immediate reset clears all destinations during overlapping transitions', () => {
  const render = harness()
  render().setOpenFolderId('a')
  render().setOpenFolderId('b')
  render().closeFolderImmediately()
  assert.equal(render().openFolderId, null)
  assert.equal(render().activeFolderSharedLayoutIds.size, 0)
})
