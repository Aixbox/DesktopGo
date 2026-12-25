import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import * as library from './layoutLibrary.ts'
import * as versions from './versions.ts'
import * as store from '../icon-grid/services/layoutStore.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
}
const controller = compile('./useLayoutLibraryController.ts')
const settings = compile('../settings/LayoutLibraryPanel.tsx')
function hooks() {
  const slots = []
  let cursor = 0
  const react = {
    useState(value) {
      const i = cursor++
      if (!(i in slots)) slots[i] = value
      return [
        slots[i],
        next => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next
        },
      ]
    },
    useRef: current => (slots[cursor++] ??= { current }),
    useMemo: fn => fn(),
    useCallback(fn, deps) {
      const i = cursor++
      if (!slots[i] || deps.some((v, j) => v !== slots[i].deps[j])) slots[i] = { fn, deps }
      return slots[i].fn
    },
    useLayoutEffect(fn, deps) {
      const i = cursor++
      if (!slots[i] || deps.some((v, j) => v !== slots[i].deps[j])) {
        slots[i]?.cleanup?.()
        slots[i] = { deps, cleanup: fn() }
      }
    },
  }
  return {
    react,
    reset() {
      cursor = 0
    },
    unmount() {
      slots.forEach(slot => slot?.cleanup?.())
    },
  }
}
function findButton(node, label) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.map(child => findButton(child, label)).find(Boolean)
  if (node.type === 'Button' && [node.props.children].flat().includes(label)) return node.props
  return findButton(node.props?.children, label)
}
async function fixture(t, entry) {
  const { react, reset, unmount } = hooks()
  globalThis.window = {}
  t.after(() => {
    unmount()
    clearMocks()
    delete globalThis.window
  })
  const initial = {
    version: 9,
    items: ['a', 'b'].map(key => ({ type: 'icon', key })),
    slots: ['a', 'b'],
    dockKeys: [],
    columns: 2,
    pageSize: 2,
    geometryKey: 'medium:medium:true',
  }
  const baseline = JSON.stringify(initial)
  const data = { baseline, scope: 'paged', geometry: initial.geometryKey }
  const version = {
    id: 'v1',
    scope: 'paged',
    kind: 'saved',
    revision: 3,
    name: 'Work',
    createdAt: 1,
    payload: baseline,
  }
  const writes = [],
    errors = [],
    questions = []
  const answer = Promise.withResolvers()
  mockIPC((cmd, args) => {
    switch (cmd) {
      case 'get_layout_payload':
        return data.baseline
      case 'get_layout_version':
        return { ...version, id: args.id }
      case 'list_layout_versions':
        return [{ ...version }]
      case 'delete_layout_version':
      case 'save_layout_version':
      case 'set_layout_payload':
        writes.push({ cmd, args: structuredClone(args) })
        return
      default:
        throw new Error(cmd)
    }
  })
  const jsx = (type, props) => ({ type, props })
  const toast = { error: message => errors.push(message), success() {} }
  const i18n = { translate: text => text }
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/lib/i18n': i18n,
    '@/components/ui/toast': { useToast: () => toast },
    './messages': { libraryText: i18n.translate },
    './versions': versions,
    './layoutLibrary': library,
    '@/components/icon-grid/services/layoutStore': store,
    '@/components/layout-library/layoutLibrary': library,
    '../layout-library/versions': versions,
    '../layout-library/messages': { libraryText: i18n.translate },
    '@/components/ui/button': { Button: 'Button' },
    '@/components/layout-library/useLayoutHoverPreview': {
      useLayoutHoverPreview: () => ({ hide() {} }),
    },
    '@/stores/iconStore': {
      useIconStore: select => select({ icons: [{ id: 'a' }], hydrateSettings: async () => {} }),
    },
  }
  function load(code) {
    const exports = {}
    runInNewContext(code, {
      exports,
      structuredClone,
      require: key => modules[key] ?? {},
      console: { error() {} },
      document: { querySelector: () => null },
      window: {
        confirm(text) {
          questions.push(text)
          return answer.promise
        },
      },
    })
    return exports
  }
  const api = load(controller)
  modules['../layout-library/useLayoutLibraryController'] = api
  const panel = load(settings)
  const isSettings = entry === 'settings'
  react.useEffect = isSettings ? react.useLayoutEffect : () => {}
  function render() {
    reset()
    return isSettings
      ? panel.LayoutLibraryPanel()
      : api.useLayoutLibraryController({
          gridViewMode: data.scope,
          currentGeometryKey: data.geometry,
          onBeforeOpen() {},
          fetchIcons: async () => {},
          bumpLayoutToken() {},
        })
  }
  if (isSettings) {
    render()
    await tick()
  } else {
    await render().openLayoutLibrary()
    await render().previewLayoutVersion(version)
    data.draft = { ...render().previewLayout, slots: ['b', 'a'] }
    render().editPreview(data.draft)
  }
  const begin = () => {
    if (isSettings) return findButton(render(), '删除').onClick()
    return entry === 'apply'
      ? render().applyLayoutPreview()
      : render().deleteLayoutVersion({ ...version })
  }
  const pending = begin()
  await tick()
  assert.equal(questions.length, 1)
  assert.deepEqual(writes, [])
  const settle = async value => {
    if (value instanceof Error) answer.reject(value)
    else answer.resolve(value)
    await pending
    await tick()
  }
  return { render, begin, questions, settle, unmount, data, writes, version, errors }
}

for (const entry of ['apply', 'drawer', 'settings']) {
  test(`${entry}: pending desktop dialog does not write; only one delayed true is accepted`, async t => {
    const f = await fixture(t, entry)
    f.begin()
    await tick()
    assert.equal(f.questions.length, 1)
    assert.deepEqual(f.writes, [])
    await f.settle(true)
    assert.deepEqual(f.errors, [])
    if (entry === 'apply') {
      assert.deepEqual(
        f.writes.map(w => w.cmd),
        ['save_layout_version', 'set_layout_payload']
      )
      assert.deepEqual(f.writes[0].args.payload, {
        raw: f.data.baseline,
        source: { kind: 'current' },
      })
      assert.deepEqual(JSON.parse(f.writes[1].args.payload).slots, ['b', 'a'])
    } else {
      assert.deepEqual(f.writes, [
        {
          cmd: 'delete_layout_version',
          args: { id: 'v1', expected: { scope: 'paged', revision: 3 } },
        },
      ])
    }
  })
  for (const value of [false, null, 'true', new Error('dialog unavailable')])
    test(`${entry}: ignores ${typeof value} ${value}`, async t => {
      const f = await fixture(t, entry)
      await f.settle(value)
      assert.deepEqual(f.writes, [])
      assert.equal(f.errors.length, value instanceof Error ? 1 : 0)
    })
  for (const change of ['stale version', 'changed baseline', 'closed', 'mode'])
    test(`${entry}: invalidates approval on ${change}`, async t => {
      const f = await fixture(t, entry)
      if (change === 'stale version') f.version.revision++
      if (change === 'changed baseline') f.data.baseline = null
      if (change === 'closed') f.unmount()
      if (change === 'mode') {
        if (entry === 'settings') findButton(f.render(), '侧栏分组').onClick()
        else f.data.scope = 'scroll'
        f.render()
      }
      await f.settle(true)
      assert.deepEqual(f.writes, [])
    })
}
for (const entry of ['apply', 'drawer'])
  for (const change of ['edited', 'mutated', 'cancelled', 'reselected', 'replaced', 'geometry'])
    test(`${entry}: ${change} preview cannot reuse confirmation`, async t => {
      const f = await fixture(t, entry)
      if (change === 'edited') f.render().editPreview({ ...f.data.draft, slots: ['a', 'b'] })
      if (change === 'mutated') f.data.draft.slots.reverse()
      if (change === 'cancelled') f.render().cancelLayoutPreview()
      if (change === 'geometry') {
        f.data.geometry = 'large:large:false'
        f.render()
      }
      if (change === 'reselected' || change === 'replaced')
        await f
          .render()
          .previewLayoutVersion({ ...f.version, id: change === 'reselected' ? 'v1' : 'v2' })
      await f.settle(true)
      assert.deepEqual(f.writes, [])
    })
