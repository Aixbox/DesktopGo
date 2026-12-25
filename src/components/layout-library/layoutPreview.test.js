import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { assertCurrent, impactText } from './versions.ts'
import { parsePersistedLayoutStrict } from '../icon-grid/services/layoutStore.ts'

test('library preview keeps edits local, discards cancelled and late versions, and applies exactly the visible order', async () => {
  const initial = {
    version: 9,
    items: ['a', 'b'].map(key => ({ type: 'icon', key })),
    slots: ['a', 'b'],
    dockKeys: [],
    pageSize: 2,
    columns: 2,
    geometryKey: 'medium:medium:true',
  }
  const baseline = JSON.stringify(initial)
  const writes = []
  const history = []
  const late = Promise.withResolvers()
  const state = []
  let cursor = 0
  const modules = {
    react: {
      useState(value) {
        const index = cursor++
        if (!(index in state)) state[index] = value
        return [
          state[index],
          next => {
            state[index] = typeof next === 'function' ? next(state[index]) : next
          },
        ]
      },
      useRef: current => (state[cursor++] ??= { current }),
      useCallback: fn => fn,
      useEffect() {},
      useLayoutEffect() {},
    },
    '@/lib/i18n': { translate: text => text },
    '@/components/ui/toast': { useToast: () => ({ success() {}, error: assert.fail }) },
    './messages': { libraryText: text => text },
    './versions': {
      assertCurrent,
      impactText,
      readVersion: async (scope, { id }) => {
        if (id === 'late') await late.promise
        return {
          detail: { scope, id, payload: baseline },
          layout: parsePersistedLayoutStrict(baseline, scope),
        }
      },
    },
    './layoutLibrary': {
      setLayoutHistoryPaused() {},
      saveLayoutVersion: async entry => history.push(entry.payload),
    },
    '@/components/icon-grid/services/layoutStore': {
      readLayoutPayload: async () => baseline,
      parsePersistedLayoutStrict,
      writePersistedLayout: async (layout, scope, revision) =>
        writes.push([layout.slots, scope, revision]),
    },
  }
  const exports = {}
  const code = ts.transpileModule(
    readFileSync(new URL('./useLayoutLibraryController.ts', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }
  )
  runInNewContext(code.outputText, {
    exports,
    structuredClone,
    require: name => modules[name],
    document: { querySelector: () => null },
    window: {
      confirm: text => {
        assert.match(text, /缺失跳过/)
        return true
      },
    },
  })
  const render = () => {
    cursor = 0
    return exports.useLayoutLibraryController({
      currentGeometryKey: initial.geometryKey,
      gridViewMode: 'paged',
      fetchIcons: async () => {},
      bumpLayoutToken() {},
      onBeforeOpen() {},
    })
  }
  await render().openLayoutLibrary()
  await render().previewLayoutVersion({ id: 'a' })
  const first = render()
  first.editPreview({ ...first.previewLayout, slots: ['b', 'a'] })
  const pending = first.previewLayoutVersion({ id: 'late' })
  first.cancelLayoutPreview()
  late.resolve({ payload: baseline })
  await pending
  assert.equal(render().previewLayout, undefined)
  assert.deepEqual(writes, [])
  await render().openLayoutLibrary()
  await render().previewLayoutVersion({ id: 'a' })
  const second = render()
  assert.deepEqual(second.previewLayout.slots, ['a', 'b'])
  second.editPreview({ ...second.previewLayout, slots: ['b', 'a'] })
  await second.applyLayoutPreview()
  assert.deepEqual(writes, [[['b', 'a'], 'paged', 0]])
  assert.deepEqual(history, [baseline])
  assert.equal(render().isLayoutLibraryOpen, false)
})
