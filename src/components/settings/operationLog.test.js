import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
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

test('clearing requires an explicit confirmation and consumes it exactly once', async () => {
  const calls = []
  const errors = []
  let fail = false
  const modules = {
    react: {
      useCallback: fn => fn,
      useEffect: () => {},
      useMemo: build => build(),
      useRef: current => ({ current }),
      useState: initial => [initial ?? [{ action: 'create', at: 0 }], () => {}],
    },
    'react/jsx-runtime': jsx,
    'lucide-react': { RefreshCw: 'refresh', Trash2: 'trash' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/toast': { useToast: () => ({ error: message => errors.push(message) }) },
    '@/lib/i18n': { useI18n: () => ({ t: text => text, locale: 'zh-CN' }) },
    './operationLog': { describeOperation },
    '@tauri-apps/api/core': {
      invoke: async command => {
        calls.push(command)
        if (fail) throw new Error('disk busy')
        return []
      },
    },
  }
  const source = readFileSync(new URL('./OperationLogPanel.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    require: name => modules[name],
    window: { confirm: async () => false },
  })
  const [header, dialog] = exports.OperationLogPanel().props.children
  const request = header.props.children[1].props.children[1].props
  const panel = dialog.props.children
  assert.match(dialog.props.className, /window-portal-overlay/)
  assert.doesNotMatch(dialog.props.className, /shadow-|backdrop:bg-/)
  assert.match(panel.props.className, /shadow-lg/)
  const [cancel, confirm] = panel.props.children[2].props.children.map(
    button => button.props.onClick
  )
  const modal = {
    open: false,
    showModal: () => (modal.open = true),
    close: () => (modal.open = false),
  }
  dialog.props.ref.current = modal

  assert.equal(request.disabled, false)
  request.onClick()
  assert.equal(modal.open, true)
  assert.deepEqual(calls, [])
  cancel()
  assert.equal(modal.open, false)
  request.onClick()
  modal.close() // Escape closes a native dialog.
  await confirm()
  assert.deepEqual(calls, [])

  request.onClick()
  await Promise.all([confirm(), confirm()])
  assert.deepEqual(calls, ['clear_operation_log', 'list_operation_log'])
  fail = true
  request.onClick()
  await confirm()
  assert.equal(modal.open, false)
  assert.deepEqual(errors, ['清空操作日志失败，请重试。'])
  assert.deepEqual(calls, ['clear_operation_log', 'list_operation_log', 'clear_operation_log'])
})
