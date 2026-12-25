import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const load = async (name, deps) => {
  const source = await readFile(new URL(name, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  })
  const exports = {}
  runInNewContext(outputText, { exports, require: key => deps[key] })
  return exports
}

async function harness(invoke) {
  const service = await load('backupService.ts', { '@tauri-apps/api/core': { invoke } })
  const slots = []
  let cursor = 0
  let cleanup
  const react = {
    useRef(initial) {
      const i = cursor++
      return (slots[i] ??= { current: initial })
    },
    useState(initial) {
      const i = cursor++
      slots[i] ??= initial
      return [
        slots[i],
        next => {
          slots[i] = next
        },
      ]
    },
    useEffect(setup) {
      cleanup ??= setup()
    },
  }
  const { useBackup } = await load('useBackup.ts', { react, './backupService': service })
  function render() {
    cursor = 0
    return useBackup()
  }
  const state = render()
  state.dialog.current = {
    open: false,
    showModal() {
      this.open = true
    },
    close() {
      this.open = false
    },
  }
  return { render, cleanup }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('create opens the save picker directly and allows retry after cancellation', async () => {
  let attempts = 0
  const path = String.raw`D:\我的备份\升级前.zip`
  const { render } = await harness(async (command, input) => {
    if (command === 'backup_notice') return null
    assert.equal(command, 'backup_create')
    assert.equal(input, undefined)
    attempts++
    return attempts === 1 ? null : { path, summary: { files: 11 } }
  })
  render().open('create')
  render().open('create')
  assert.equal(attempts, 1)
  assert.equal(render().busy, 'create')
  await settle()
  assert.equal(render().dialog.current.open, false)
  assert.equal(render().result, null)
  render().open('create')
  await settle()
  assert.equal(render().result.created.path, path)
  assert.equal(render().result.created.summary.files, 11)
})

test('ZIP validation errors allow retry; restoring requires confirmation and ignores double clicks', async () => {
  const calls = []
  let failing = true
  const { render } = await harness(async (command, input) => {
    if (command === 'backup_notice') return null
    calls.push(command)
    if (command === 'backup_preview') {
      assert.equal(input, undefined)
      if (failing) throw 'corrupt'
      return { id: 'verified', summary: { legacy: true, icons: 7 } }
    }
    assert.deepEqual(Object.keys(input), ['id'])
    assert.equal(input.id, 'verified')
  })
  render().open('preview')
  await settle()
  assert.match(render().error, /完整性/)
  assert.equal(render().dialog.current.open, false)
  failing = false
  render().open('preview')
  assert.equal(render().busy, 'preview')
  await settle()
  assert.equal(render().review.summary.icons, 7)
  render().cancel()
  await settle()
  assert.deepEqual(calls, ['backup_preview', 'backup_preview', 'backup_cancel'])
  render().open('preview')
  await settle()
  render().confirmRestore()
  render().confirmRestore()
  assert.equal(render().busy, 'restore')
  await settle()
  assert.equal(calls.filter(c => c === 'backup_restore').length, 1)
  assert.equal(render().result.restarting, true)
})
