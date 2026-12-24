import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as folders from './bestMatchFolders.ts'
import * as scheduling from './rangeScheduling.ts'
import * as cache from './resultCache.ts'
import * as state from './searchState.ts'

function load(name, modules) {
  const source = readFileSync(new URL(name, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  runInNewContext(compiled.outputText, {
    exports,
    require: key => modules[key],
    window: { setTimeout: callback => setImmediate(callback), clearTimeout: clearImmediate },
  })
  return exports
}

function harness(fileDialog) {
  const calls = []
  const effects = []
  const cells = []
  let cursor = 0
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = initial
        return [cells[index], next => (cells[index] = next)]
      },
      useRef: current => ({ current }),
      useCallback: callback => callback,
      useMemo: compute => compute(),
      useEffect: effect => effects.push(effect),
    },
    '@tauri-apps/api/core': {
      async invoke(command, { keys }) {
        if (command !== 'get_layout_payloads') return calls.push(command)
        if (keys.includes('search.lastFilter')) calls.push('lastFilter')
        return [
          { key: 'search.defaultFilter', payload: '"pictures"' },
          { key: 'search.lastFilter', payload: '"folders"' },
        ]
      },
    },
    './api': {
      getDefaultLauncherFolders: async () => [],
      searchFiles: async query => {
        calls.push(query.keyword)
        return { items: [], totalResults: 5000 }
      },
      getCompleteSearchSnapshot: async () => calls.push('snapshot'),
    },
    './bestMatchFolders': folders,
    './history': {
      loadSearchHistory: async () => [],
      addSearchHistoryEntry: async () => calls.push('history'),
    },
    './priority': { buildSearchPriorityRules: () => [] },
    './rangeScheduling': scheduling,
    './relevance': { rankSearchPageItems: items => ({ items, highPriorityItems: [] }) },
    './resultCache': cache,
    './searchState': state,
  }
  modules['./filters'] = load('./filters.ts', modules)
  modules['./settings'] = load('./settings.ts', modules)
  const { useSearch } = load('./useSearch.ts', modules)
  const render = () => {
    cursor = 0
    effects.length = 0
    return useSearch({ fileDialog })
  }
  const runEffects = () => {
    const cleanups = effects.map(effect => effect())
    return () => cleanups.forEach(cleanup => cleanup?.())
  }
  render()
  runEffects()
  return { calls, render, runEffects }
}

test('dialog loads and reloads all types without touching launcher filters, history or snapshots', async () => {
  const { calls, render, runEffects } = harness(true)
  await settle()
  assert.equal(render().settings.defaultFilter, 'pictures')
  assert.equal(render().filter, 'all')
  await render().reloadSettings()
  assert.equal(render().filter, 'all')
  render().setFilter('folders')
  render().setKeyword('file: ext:txt report')
  render().submitSearch()
  render()
  runEffects()
  await settle()
  assert.deepEqual(calls, ['file: ext:txt report'])
})

test('launcher still uses its remembered filter on initial load and reload', async () => {
  const { calls, render } = harness(false)
  await settle()
  assert.equal(render().filter, 'folders')
  await render().reloadSettings()
  assert.equal(render().filter, 'folders')
  assert.equal(calls.filter(call => call === 'lastFilter').length, 2)
})

test('unmounting standalone search cancels queued requests for more results', async () => {
  const { calls, render, runEffects } = harness(false)
  await settle()
  render().setKeyword('report')
  const session = render()
  const unmount = runEffects()
  await settle()
  assert.ok(calls.some(call => call.includes('report')))
  calls.length = 0
  const page = session.settings.maxResultsPerPage
  session.requestRange(page, page)
  await settle()
  assert.equal(calls.length, 1)
  session.requestRange(2 * page, 2 * page)
  unmount()
  await settle()
  assert.equal(calls.length, 1)
})
