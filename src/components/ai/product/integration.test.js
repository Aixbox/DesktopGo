import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'vite'
import { mockIPC, clearMocks, mockWindows } from '@tauri-apps/api/mocks'
import { mountBackupGate } from './backup/gate.ts'
import { DEFAULT_BUILTIN_WALLPAPER_IMAGE } from '../../../lib/builtinWallpapers.ts'
import { reviewFlow } from './reviewFlow.js'
import { settingDefaults } from '../settings/index.ts'
import { listenInventory } from '../conversation/inventory.ts'
import { listenAssistantConsumers } from '../conversation/consumers.ts'
import { writePersistedLayout, readLayoutStrict } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import { createSkillStore } from '../skills/store.ts'
import { F1 } from '../contracts/tests/fixtures.ts'
import { imageProof } from '../effects/proof.ts'
import {
  createModels,
  fauxProvider,
  fauxAssistantMessage as reply,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { executePiAgent } from '../piAgent.ts'
import { renderModule } from '../renderAiTestModule.js'
import pkg from '../../../../package.json' with { type: 'json' }
const { version } = pkg

// Bundle the same controller and lazy product entry as the webview. Replace only
// W09 readiness, never the catalog, policy, plan coordinator or action executors.
const [bundle] = await build({
  mode: 'production',
  logLevel: 'error',
  plugins: [
    {
      name: 'local-history',
      enforce: 'pre',
      resolveId(id) {
        if (id.endsWith('settings/aiUsage/ready')) return '\0barrier'
      },
      load(id) {
        if (id === '\0barrier') return 'export const usageAccess={ready:async()=>true,port:{}}'
      },
    },
  ],
  build: {
    write: false,
    lib: { entry: 'src/components/ai/conversation/controller.ts', formats: ['es'] },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
const output = bundle.output.find(o => o.type === 'chunk' && o.isEntry)
const storage = new Map()
const localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, v),
  removeItem: k => storage.delete(k),
}
Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true })
globalThis.window = globalThis
const { createConversation } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.code).toString('base64')
)
function setup(t, product) {
  const db = new Map(),
    calls = [],
    events = [],
    listeners = new Map()
  const saved = {
    ...settingDefaults,
    launchpadBackgroundImage: DEFAULT_BUILTIN_WALLPAPER_IMAGE,
    launchpadGridViewMode: 'scroll',
    fileDialogSearchEnabled: false,
    showHiddenIconsEntry: false,
  }
  const icons = ['git', 'steam', 'pin'].map(id => ({
    id,
    name: id,
    path: 'C:\\' + id + '.exe',
    target_path: 'C:\\' + id + '.exe',
    item_type: 'executable',
  }))
  const off = listenInventory(() => ({ ...saved, icons, loading: false, error: null }))
  const stop = listenAssistantConsumers({
    refresh: async () => {},
    effective: async key =>
      key === 'launchpadBackgroundImage'
        ? imageProof(saved[key], saved.launchpadBackgroundSource)
        : saved[key],
  })
  t.after(() => {
    off()
    stop()
    setLayoutHistoryPaused(false)
  })
  setLayoutHistoryPaused(true)
  mockWindows('ai')
  globalThis.confirm = async () => !state.deny
  t.after(() => {
    delete globalThis.confirm
  })
  const state = {
    revision: 1,
    entries: [],
    opened: [],
    writes: [],
    deny: false,
    config: {
      enabled: true,
      model: 'first',
      modelOptions: ['first', 'second'],
      apiKey: 'privateKey',
      baseUrl: 'https://private.local',
      customPrompt: 'privatePrompt',
    },
  }
  mockIPC((cmd, args) => {
    calls.push(cmd)
    switch (cmd) {
      case 'ai_memory':
        return {
          revision: state.revision,
          entries: state.entries,
          deleted: [],
          hasLegacyRules: false,
          undoTopic: null,
        }
      case 'plugin:store|load':
        return 1
      case 'plugin:store|get':
        return [{ aiConfig: state.config, ...saved }[args.key], true]
      case 'get_desktop_tile_enabled':
        return args.onResult.onmessage({ Ok: false })
      case 'get_live_window_mode':
        return saved.windowMode
      case 'get_window_persistent_enabled':
        return saved.windowPersistent
      case 'get_builtin_icon_categories':
        return { entries: [] }
      case 'plugin:event|emit':
        return
      case 'plugin:store|set':
        assert.equal(args.key, 'aiConfig')
        state.config = args.value
        return
      case 'plugin:store|save':
        return
      case 'get_updater_configuration_status':
        return {
          configured: true,
          currentVersion: version,
          target: 'windows',
          endpoints: ['https://private.local'],
        }
      case 'check_for_app_update':
        return {
          configured: true,
          currentVersion: version,
          target: 'windows',
          available: true,
          update: { version: '9.9.9', currentVersion: version, body: 'news https://private.local' },
          candidate: { version: '9.9.9', candidateId: 'local-handle' },
        }
      case 'install_app_update':
        assert.equal(args.expected.candidateId, 'local-handle')
        return
      case 'create_settings_window':
      case 'activate_settings_window':
      case 'activate_main_window':
        return
      case 'backup_create':
        return state.fail
          ? null
          : {
              path: 'D:/Private/archive.zip',
              summary: { icons: 2, history: 3, external: 0, importedFiles: 0, legacy: false },
            }
      case 'backup_notice':
        return null
      case 'list_layout_versions':
        return []
      case 'plugin:store|get_store':
        return 1
      case 'plugin:app|version':
        return version
      case 'get_file_dialog_search_enabled':
        return false
      case 'get_layout_payload':
        return db.get(args.key) ?? null
      case 'get_layout_payloads':
        return args.keys.flatMap(key => (db.has(key) ? [{ key, payload: db.get(key) }] : []))
      case 'get_default_launcher_folders':
        return []
      case 'set_layout_payload':
        assert.equal(args.expectedRevision, JSON.parse(db.get(args.key) ?? '{}').revision ?? 0)
        db.set(args.key, args.payload)
        return
      case 'commit_search_preferences':
        state.writes.push(args.changes)
        for (const { key, value } of args.changes) db.set('search.' + key, JSON.stringify(value))
        return
      case 'plugin:window|set_focus':return
      case 'plugin:event|listen':
        listeners.set(args.event, args.handler)
        return args.handler
      case 'plugin:event|unlisten':
        listeners.delete(args.event)
        return
      case 'plugin:event|emit_to':
        events.push(args)
        if (listeners.has(args.event)) {
          if (
            args.event.endsWith(':hello') ||
            args.payload?.action === 'measure' ||
            args.payload?.action === 'show'
          ) {
            const payload = args.event.endsWith(':hello')
              ? { connection: args.payload, epoch: 'host', seq: 0 }
              : {
                  ...args.payload,
                  action: args.payload.action === 'measure' ? 'measured' : 'ready',
                  measurement: F1.final.preview.measurement,
                }
            queueMicrotask(() =>
              window.__TAURI_INTERNALS__.runCallback(listeners.get(args.event), {
                event: args.event,
                payload,
              })
            )
            return
          }
          mockWindows(args.event === 'desktopgo-zip-request' ? 'settings' : 'ai')
          window.__TAURI_INTERNALS__.runCallback(listeners.get(args.event), {
            event: args.event,
            payload: args.payload,
          })
        }
        return
      case 'search_local_page':
        return {
          version: 'v1',
          challenge: args.forApproval ? 'native-private' : null,
          identities: ['a', 'b'],
          page: {
            ...args.query,
            items: ['One', 'Two'].map(folder => ({
              name: 'Editor.exe',
              parent: `C:\\${folder}`,
              path: `C:\\${folder}\\Editor.exe`,
              isFile: true,
              isFolder: false,
              runCount: 0,
            })),
            hasMore: false,
            provider: 'installed',
            runtimeState: 'installed_ready',
          },
        }
      case 'open_local_result':
        if (args.cancel) return null
        if (args.nonce === 'native-private') {
          state.vote?.()
          if (state.deny) throw 'denied'
          return 'approved-private'
        }
        assert.equal(args.nonce, 'approved-private')
        state.opened.push(args.index)
        return null
      default:
        throw Error('Unexpected ' + cmd)
    }
  })
  const c = createConversation()
  c.switchSession('s')
  c.choose({ kind: 'chat' }, { product })
  t.after(() => {
    c.release()
    clearMocks()
  })
  return { c, state, calls, db, events, saved,icons, send:({event,payload},action)=>window.__TAURI_INTERNALS__.runCallback(listeners.get(event),{event,payload:{...payload,action}}) }
}
const start = async (c, text) =>
  c.begin('s', crypto.randomUUID(), new AbortController(), c.get().selection, text)
async function ask(c, text, id, args) {
  const turn = await start(c, text),
    { context, registry } = turn.runtime
  const visible = registry.list().filter(info => context.scope.operations.includes(info.id))
  const index = visible.findIndex(info => info.id === id)
  assert.notEqual(index, -1)
  await turn.finish(false)
  const provider = fauxProvider(),
    models = createModels(),
    sent = []
  models.setProvider(provider.provider)
  const tool = (name, args) => reply([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  provider.setResponses([
    tool('discover_tools', { query: id }),
    tool(`cap_${index + 1}`, args),
    reply('review'),
  ])
  const { runner } = renderModule('./conversation/run.ts', {
    '../../settings/aiUsage/ready': {
      withConnectionUsage: fn => fn({ record: async () => ({ ok: true }) }),
    },
    '../../settings/aiUsage/messages': { settingsText: () => () => '' },
    '../piRuntime': {
      runPi: (input, controller) =>
        executePiAgent({
          ...input,
          signal: controller.signal,
          model: provider.getModel(),
          emit() {},
          streamFn(model, context, options) {
            sent.push(structuredClone(context.messages))
            return models.streamSimple(model, context, options)
          },
        }),
    },
  })
  await runner(
    c,
    false,
    {}
  )(
    {
      sessionId: 's',
      requestId: crypto.randomUUID(),
      config: { model: 'demo', apiKey: 'mock', reasoningEffort: 'none' },
      messages: [{ role: 'user', content: text }],
    },
    new AbortController()
  )
  return JSON.stringify(sent)
}
test('HELP-01 user question reaches W01 diagnosis, bundled citations and local settings target without writes', async t => {
  const { c, state } = setup(t, 'help')
  const sent = await ask(c, '为什么伴随搜索不出现？', 'help.diagnose', { topic: 'companion' })
  assert.match(sent, /hypotheses/)
  assert.equal(c.get().product.state.diagnosis.settings.settingId, 'file-dialog-search')
  assert.ok(c.get().product.state.diagnosis.evidence.citations.length)
  assert.deepEqual(state.writes, [])
})
reviewFlow(setup)
test('APP-01 Pi temporary results remain local; duplicate requires specific row, isolated approval and native acceptance', async t => {
  const { c, state } = setup(t, 'search')
  const sent = await ask(c, '仅查应用和文件夹', 'search.local', {
    keyword: 'Editor',
    filters: ['executables', 'folders'],
  })
  assert.doesNotMatch(sent, /Editor.exe|native-private|One|Two/)
  const p = c.get().product,
    view = p.state.view
  assert.ok(view.rows.every(row => row.ambiguous))
  assert.equal(c.get().plan, null)
  await p.choose(view.pageId, view.rows[1].id)
  const plan = c.get().plan
  await c.review('submit')
  await c.confirm(plan, [])
  assert.equal(c.get().error, 'confirmation-required')
  assert.deepEqual(state.opened, [])
  await c.review('submit')
  await c.confirm(c.get().plan, c.get().plan.confirmations)
  assert.deepEqual(state.opened, [1])
  assert.equal(c.get().plan.state, 'applied')
  assert.deepEqual(state.writes, [])
})
for (const reason of ['deny', 'protect', 'revoke'])
  test('APP-01 local selection stops after ' + reason, async t => {
    const { c, state } = setup(t, 'search')
    await c.localProduct(false)
    const p = c.get().product
    await p.call('search.local', { keyword: 'Editor' })
    const view = p.state.view
    await p.choose(view.pageId, view.rows[0].id)
    const plan = c.get().plan
    state.deny = reason === 'deny'
    state.vote = () => {
      if (reason === 'protect') state.revision++
      if (reason === 'revoke') c.release()
    }
    await c.review('submit')
    await c.confirm(plan, plan.confirmations)
    assert.notEqual(c.get().plan?.state, 'applied')
    assert.deepEqual(state.opened, [])
  })
for (const mode of ['deny', 'fail', 'verified'])
  test(`OPS-01 backup hard gate survives reopening: ${mode}`, { timeout: 6000 }, async t => {
    const { c, state, calls, events } = setup(t, 'search')
    mockWindows('settings')
    const off = mountBackupGate(false)
    mockWindows('ai')
    state.fail = mode === 'fail'
    state.deny = mode === 'deny'
    try {
      await ask(c, '先备份再修改目录匹配', 'search.plan', { includeFoldersInMatch: true })
      const plan = c.get().plan
      assert.ok(plan.context.baseline.includes(':zip:'))
      c.release()
      await c.reopen(plan)
      await c.review('submit')
      await c.confirm(c.get().plan, [])
      assert.equal(calls.filter(k => k === 'backup_create').length, mode === 'deny' ? 0 : 1)
      assert.equal(state.writes.length, mode === 'verified' ? 1 : 0)
      assert.equal(c.get().plan.state, mode === 'verified' ? 'applied' : 'preview')
      assert.doesNotMatch(JSON.stringify(events), /archive.zip|Private|privateKey/)
    } finally {
      off()
      await new Promise(setImmediate)
    }
  })
test('OPS-02 Pi public models, no automatic checks; local switch and install require independent decisions', async t => {
  const { c, state, calls } = setup(t, 'models')
  const sent = await ask(c, '查看模型', 'product.models', {})
  assert.match(sent, /second/)
  assert.doesNotMatch(sent, /privateKey|private.local|privatePrompt|local-handle/)
  assert.ok(!calls.includes('check_for_app_update'))
  const p = c.get().product
  await p.models.check()
  const release = p.state.update.release
  assert.doesNotMatch(release.notes, /private.local/)
  const call = {
    id: 'product.switchModel',
    version: 1,
    args: { snapshot: p.state.models.snapshot, target: 'second' },
  }
  await p.models.confirm(call)
  assert.equal(state.config.model, 'second')
  assert.ok(!calls.includes('install_app_update'))
  await assert.rejects(() => p.models.confirm(call))
  state.deny = true
  await p.models.confirm({
    id: 'product.installUpdate',
    version: 1,
    args: { snapshot: release.snapshot, target: release.version },
  })
  assert.ok(!calls.includes('install_app_update'))
  await p.models.check()
  state.deny = false
  const approved = p.state.update.release
  await p.models.confirm({
    id: 'product.installUpdate',
    version: 1,
    args: { snapshot: approved.snapshot, target: approved.version },
  })
  assert.equal(p.state.outcome, 'restart-required')
  assert.equal(calls.filter(k => k === 'install_app_update').length, 1)
})
test('PRO-01 local manager saves and previews actual search settings and rules; W02 only writes after approval', async t => {
  const { c, state, db } = setup(t, 'scenes')
  c.choose({ kind: 'settings' }, { product: 'scenes' })
  await c.localProduct(false)
  const { service, context } = c.get().product.scenes
  const saved = await service.save(context, 0, 'Work', {
    settings: [],
    layout: false,
    search: ['matchPath'],
    rules: { grouping: 'sidebar' },
  })
  assert.ok(saved.ok, JSON.stringify(saved))
  db.set('search.matchPath', 'true')
  await c.localProduct(false)
  const p = c.get().product
  await p.call('scene.preview', { id: saved.value.id })
  const { plan } = p.state.scenePreview
  assert.ok(plan)
  assert.deepEqual(state.writes, [])
  const ticket = await p.scenes.approve(plan, 'submit', new AbortController().signal)
  const result = await p.scenes.service.confirm(plan, ticket.request, ticket.scopes, 'submit')
  assert.equal(result.value?.state, 'applied', JSON.stringify(result))
  assert.equal(db.get('search.matchPath'), 'false')
  assert.equal((await service.read()).rules.grouping, 'sidebar')
})
test('Skills: selected app planning reaches real W03 stage, missing W06 skips and never grants a lookup', async t => {
  const { c, events } = setup(t, 'skills')
  const layout = {
    geometryKey: 'initial',
    items: ['git', 'steam', 'pin'].map(key => ({ type: 'icon', key })),
    slots: null,
    dockKeys: ['pin'],
    scrollGroups: [{ id: 'a', name: 'Apps', icon: 'grid', itemIds: ['git', 'steam'] }],
    scrollGroupItemsExplicit: true,
  }
  await writePersistedLayout(layout, 'scroll', 0, false)
  const store = createSkillStore(localStorage, async fn => fn())
  const row = await store.save({
    name: 'Work',
    description: '',
    keepDock: true,
    unknownLimit: 1,
    groupBy: 'work',
  })
  assert.ok(row.ok, JSON.stringify(row))
  c.choose(
    {
      kind: 'selection',
      source: 'selection',
      layoutMode: 'scroll',
      containerId: 'a',
      entryId: 'entry',
      selectedIds: ['git'],
    },
    { product: 'skills' }
  )
  await c.localProduct(false)
  const p = c.get().product
  const result = await p.call('skills.preview', { id: row.value.id, revision: row.value.revision })
  assert.equal(result.next, 'review-skipped')
  assert.equal(result.steps.find(s => s.step === 'web.lookup').status, 'skipped')
  assert.ok(c.get().plan, JSON.stringify(result))
  await c.show()
  assert.ok(events.some(row => row.payload?.action === 'show'))
  assert.deepEqual((await readLayoutStrict('scroll')).scrollGroups, layout.scrollGroups)
  c.release()
  await assert.rejects(() => p.call('skills.search'))
})
test('MEM-01 preference request is only a scoped proposal; AUTO-01 cannot borrow chat authority', async t => {
  const { c, state, calls } = setup(t, 'preferences')
  const change = { op: 'set', topic: 'dock', choice: 'protect' }
  await ask(c, '永远别自动改 Dock', 'preferences.plan', change)
  const p = c.get().product
  assert.deepEqual(p.state.proposal, { revision: 1, change })
  assert.deepEqual(state.entries, [])
  c.choose({ kind: 'chat' }, { product: 'automation' })
  await c.localProduct(false)
  await assert.rejects(() => p.call('preferences.query', { topic: 'dock' }))
  const a = c.get().product
  assert.equal((await a.call('assistant.review.automation')).next, 'personal-review')
  await assert.rejects(() => a.call('automation.layout', { automatic: true }))
  assert.ok(!calls.includes('automation_icons'))
})
test('VIS-01 scoped theme suggestions enter W04/W02; closing invalidates the original review and no model is contacted', async t => {
  const { c, calls, saved } = setup(t, 'visual')
  c.choose({ kind: 'settings' }, { product: 'visual' })
  await c.localProduct(false)
  const { visual } = c.get().product
  assert.equal(visual.review.recipient, null)
  const candidate = {
    revision: visual.review.revision,
    suggestion: { after: { themeMode: saved.themeMode === 'dark' ? 'light' : 'dark' } },
  }
  await visual.preview(candidate)
  assert.equal(c.get().plan.diffs[0].key, 'themeMode')
  assert.ok(!calls.includes('pi_stream'))
  assert.ok(!calls.includes('plugin:store|set'))
  await c.dismiss()
  await assert.rejects(() => visual.preview(candidate))
})
test('OPS-01 later request pins the existing task and keeps the lock when reopened', async t => {
  const { c, state, db } = setup(t, 'search')
  await c.localProduct(false)
  await c.get().product.call('search.plan', { includeFoldersInMatch: true })
  const turn = await start(c, '先备份再应用')
  await turn.finish(true)
  const plan = c.get().plan
  assert.ok(
    [...db.values()]
      .map(s => JSON.parse(s))
      .some(row => row.records?.some(r => r.plan.planId === plan.planId && r.backupRequired))
  )
  c.release()
  await c.reopen(plan)
  mockWindows('settings')
  const off = mountBackupGate(false)
  mockWindows('ai')
  state.deny = true
  try {
    await c.review('submit')
    await c.confirm(c.get().plan, [])
    assert.deepEqual(state.writes, [])
    assert.equal(c.get().error, 'confirmation-required')
  } finally {
    off()
    await new Promise(setImmediate)
  }
})
test('APP-01 alias staging, approval, CAS readback and undo after reopening', async t => {
  const { c, state } = setup(t, 'search')
  const sent = await ask(c, '把所在目录加入匹配', 'search.plan', { includeFoldersInMatch: true })
  assert.match(sent, /includeFoldersInMatch/)
  assert.doesNotMatch(sent, /matchPath/)
  const plan = c.get().plan
  assert.deepEqual(plan.diffs[0].targetIds, ['search.matchPath'])
  assert.deepEqual(state.writes, [])
  await c.review('submit')
  await c.confirm(plan, [])
  assert.equal(c.get().plan.state, 'applied', c.get().error)
  c.release()
  await c.reopen(plan)
  await c.review('undo')
  await c.confirm(c.get().plan, [])
  assert.equal(c.get().plan.state, 'undone', c.get().error)
  assert.deepEqual(
    state.writes.map(row => row[0].value),
    [true, false]
  )
})
