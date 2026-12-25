import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { createStore } from 'zustand/vanilla'
import * as jsx from 'react/jsx-runtime'

function load(name, dependencies, globals = {}) {
  const source = readFileSync(new URL(name, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const exports = {}
  runInNewContext(outputText, {
    ...globals,
    exports,
    require: key => {
      assert.ok(key in dependencies, key)
      return dependencies[key]
    },
  })
  return exports
}
function harness() {
  const icons = ['alpha', 'beta', 'gamma'].map((id, i) => ({
    id,
    name: id,
    path: `C:\\synthetic\\${id}.txt`,
    target_path: id,
    item_type: 'file',
    origin: i ? 'new' : 'import',
  }))
  const writes = [],
    questions = [],
    errors = [],
    listeners = new Map()
  const state = {
    clock: 1,
    preview: false,
    native: structuredClone(icons),
    refresh: 0,
    language: 'zh',
    policy: [false, true],
  }
  const store = createStore(set => ({
    icons,
    selectionMode: true,
    selectedIconKeys: ['alpha', 'beta'],
    customNames: {},
    iconSize: 'medium',
    clearSelection: () => set({ selectedIconKeys: [], selectionMode: false }),
    fetchIcons: async () => state.refresh++,
  }))
  const settings = {
    getSetting: async key => state.policy[key === 'deleteIconSourceFile' ? 0 : 1],
    onSettingChange: async (key, callback) => {
      listeners.set(key, callback)
      return () => listeners.delete(key)
    },
  }
  const invoke = async (command, args) => {
    if (command === 'get_icons') {
      state.receipt = structuredClone(args.manualSnapshot)
      return { managed_versions: { '': 'a'.repeat(64) } }
    }
    assert.equal(command, 'delete_icons')
    writes.push(structuredClone(args))
    if (state.failure) throw new Error('deletion-incomplete')
    return args.targets.length
  }
  const useIconStore = Object.assign(() => store.getState(), store)
  const modules = {
    '@tauri-apps/api/core': { invoke },
    '@tauri-apps/plugin-dialog': {
      confirm: (message, options) =>
        new Promise((resolve, reject) => questions.push({ message, options, resolve, reject })),
    },
    '@/lib/i18n': { getCurrentLanguage: () => state.language, translate: text => text },
    '@/lib/iconLibrary': { loadVisibleIcons: async () => state.native },
    '@/lib/settingsStore': settings,
    '@/stores/iconStore': { useIconStore },
    '@/types': { ICON_SIZE_CONFIG: { medium: { logicalSize: 64 } } },
  }
  const api = load('./manualDeletion.ts', modules, {
    Date: { now: () => state.clock },
    document: { querySelector: () => (state.preview ? {} : null) },
  })
  const request = target => api.requestManualDeletion(target, msg => errors.push(msg))
  const one = () => request({ icon: icons[0], displayed: [false, true] })
  const multi = () => request({ selected: store.getState().selectedIconKeys, icons })
  const question = async (index = 0) => {
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(questions[index])
    return questions[index]
  }
  return {
    one,
    multi,
    api,
    modules,
    store,
    questions,
    question,
    listeners,
    errors,
    state,
    writes,
    icons,
  }
}

for (const answer of [false, null, undefined, 1, 'true', new Error('dialog failed')])
  test(`non-approval ${String(answer)} cannot drive IPC`, async () => {
    const h = harness(),
      result = h.one(),
      q = await h.question()
    assert.equal(h.writes.length, 0)
    if (answer instanceof Error) q.reject(answer)
    else q.resolve(answer)
    await result
    assert.equal(h.writes.length, 0)
    assert.equal(h.listeners.size, 0)
  })

test('mixed selection requires every source approval before any write; one locked IPC binds the original per-row policy', async () => {
  const h = harness()
  h.store.setState({ selectedIconKeys: ['alpha', 'beta', 'gamma'] })
  const run = h.multi()
  await h.multi()
  await h.one()
  const keep = await h.question()
  assert.equal(h.questions.length, 1)
  assert.match(keep.message, /保留源文件/)
  assert.match(keep.message, /alpha/)
  assert.doesNotMatch(keep.message, /beta/)
  keep.resolve(true)
  const first = await h.question(1)
  assert.match(first.message, /回收站/)
  assert.ok(first.message.includes(h.icons[1].path))
  first.resolve(true)
  const last = await h.question(2)
  assert.ok(last.message.includes(h.icons[2].path))
  assert.equal(h.writes.length, 0)
  last.resolve(true)
  await run
  assert.deepEqual(h.writes, [
    {
      targets: h.icons.map(({ id }) => ({ id })),
      preserveSourceFiles: false,
      expectedBatch: 'a'.repeat(64),
      manualBatch: h.state.receipt,
    },
  ])
  assert.deepEqual(h.state.receipt, {
    mode: 'launchpad',
    hidden: false,
    policy: [false, true],
    items: h.icons.map(({ id, name, path, target_path, item_type, origin }, i) => ({
      id,
      name,
      path,
      targetPath: target_path,
      itemType: item_type,
      origin,
      preserveSourceFiles: i === 0,
    })),
  })
  assert.equal(h.state.refresh, 1)
  assert.deepEqual([...h.store.getState().selectedIconKeys], [])
})

test('declining the last recycle prompt cancels the entire operation', async () => {
  const h = harness(),
    p = h.multi()
  ;(await h.question()).resolve(true)
  ;(await h.question(1)).resolve(false)
  await p
  assert.deepEqual(h.writes, [])
})

for (const [name, mutate] of Object.entries({
  selection: h => h.store.setState({ selectedIconKeys: ['gamma'] }),
  'selection changed and restored': h => {
    h.store.setState({ selectedIconKeys: [] })
    h.store.setState({ selectedIconKeys: ['alpha', 'beta'] })
  },
  removed: h => h.store.setState({ icons: h.icons.slice(1) }),
  replaced: h =>
    h.store.setState({
      icons: [{ ...h.icons[0], target_path: 'new-target' }, ...h.icons.slice(1)],
    }),
  'library changed outside window': h => (h.state.native[0].path = 'new-path'),
  'settings changed without notification': h => (h.state.policy[0] = true),
  'settings changed and restored': h => h.listeners.get('deleteNewFileSource')(false),
  'stale native modal': h => (h.state.clock += 121000),
  'preview visible': h => (h.state.preview = true),
  'launchpad closed or preview already ended': h => h.api.invalidateManualDeletion(),
}))
  test(`late true fails closed: ${name}`, async () => {
    const h = harness(),
      p = h.one(),
      q = await h.question()
    mutate(h)
    q.resolve(true)
    await p
    assert.deepEqual(h.writes, [])
    assert.equal(h.state.refresh, 0)
  })

test('stale menu policy, missing selections and previews do not even ask', async () => {
  const h = harness()
  h.state.policy = [true, true]
  await h.one()
  h.store.setState({ selectedIconKeys: ['absent'] })
  await h.multi()
  h.state.preview = true
  h.state.policy = [false, true]
  await h.one()
  assert.deepEqual(h.questions, [])
  assert.deepEqual(h.writes, [])
})

test('actual menu can unmount and lose focus before delayed native confirmation; equal catalog refresh remains valid', async () => {
  const h = harness()
  h.state.language = 'en'
  let displayed = null,
    dispose
  const { IconContextMenu } = load('./IconContextMenu.tsx', {
    ...h.modules,
    'react/jsx-runtime': jsx,
    react: {
      useState: () => [displayed, value => (displayed = value)],
      useEffect: effect => (dispose = effect()),
    },
    './manualDeletion': h.api,
    '../ai/preview/entry': {},
    '@/lib/iconContextMenu': {},
    '@/components/ui/menu': { MenuItem: 'item', MenuSeparator: 'sep', MenuShortcut: 'key' },
    '@/components/ui/toast': { useToast: () => ({ error: assert.fail }) },
    './FocusedItemMenu': { FocusedItemMenu: 'menu' },
    './IconDragOutMenuItem': {},
    './useIconDragOutEnabled': { useIconDragOutEnabled: () => false },
    '../icon-grid/views/GridItemSizeMenu': {},
    'lucide-react': {},
  })
  const render = () => {
    const child = IconContextMenu({ icon: h.icons[0] }).props.children
    return child.type(child.props).props.children.at(-3)
  }
  assert.equal(render().props.disabled, true)
  await new Promise(resolve => setImmediate(resolve))
  const item = render()
  assert.equal(item.props.disabled, false)
  item.props.onSelect()
  dispose()
  const q = await h.question()
  assert.match(q.message, /Keep source files/)
  assert.equal(h.writes.length, 0)
  h.store.setState({ icons: structuredClone(h.icons) })
  q.resolve(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.writes, [
    {
      targets: [{ id: 'alpha' }],
      preserveSourceFiles: true,
      expectedBatch: 'a'.repeat(64),
      manualBatch: h.state.receipt,
    },
  ])
})

test('uncertain native result refreshes once, reports failure and never retries', async () => {
  const h = harness()
  h.state.failure = true
  const run = h.one()
  ;(await h.question()).resolve(true)
  await run
  assert.equal(h.writes.length, 1)
  assert.equal(h.state.refresh, 1)
  assert.match(h.errors[0], /部分更改可能已生效/)
})
