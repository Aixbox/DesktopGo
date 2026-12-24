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
  state.password.current = { value: '', focus() {} }
  state.repeat.current = { value: '' }
  const submit = (value = 'synthetic-test', repeat = value) => {
    const flow = render()
    flow.password.current.value = value
    flow.repeat.current.value = repeat
    flow.submit()
  }
  return { render, submit, cleanup }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('invalid passwords, native save cancellation, retry and backup success', async () => {
  let attempts = 0
  const path = String.raw`D:\我的备份\升级前.dgobak`
  const { render, submit } = await harness(async command => {
    if (command === 'backup_notice') return null
    assert.equal(command, 'backup_create')
    attempts++
    return attempts === 1 ? null : { path, summary: { files: 11 } }
  })
  render().open('create')
  submit('short')
  assert.match(render().error, /10/)
  submit('synthetic-test', 'mismatch')
  assert.match(render().error, /不一致/)
  assert.equal(attempts, 0)
  submit()
  assert.equal(render().password.current.value, '')
  await settle()
  assert.equal(render().dialog.current.open, false)
  assert.equal(render().result, null)
  render().open('create')
  submit()
  await settle()
  assert.equal(render().result.created.path, path)
  assert.equal(render().result.created.summary.files, 11)
})

test('wrong password is actionable; preview never applies without confirmation and double clicks are ignored', async () => {
  const calls = []
  let failing = true
  const { render, submit } = await harness(async (command, input) => {
    if (command === 'backup_notice') return null
    calls.push(command)
    if (command === 'backup_preview') {
      if (failing) throw 'password'
      return { id: 'verified', summary: { legacy: true, icons: 7 } }
    }
    assert.deepEqual(Object.keys(input), ['id'])
    assert.equal(input.id, 'verified')
  })
  render().open('preview')
  submit()
  await settle()
  assert.match(render().error, /密码/)
  failing = false
  submit()
  assert.equal(render().busy, 'preview')
  await settle()
  assert.equal(render().review.summary.icons, 7)
  render().cancel()
  await settle()
  assert.deepEqual(calls, ['backup_preview', 'backup_preview', 'backup_cancel'])
  render().open('preview')
  submit()
  await settle()
  render().submit()
  render().submit()
  assert.equal(render().busy, 'restore')
  await settle()
  assert.equal(calls.filter(c => c === 'backup_restore').length, 1)
  assert.equal(render().result.restarting, true)
})
