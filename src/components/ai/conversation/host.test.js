import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import {
  createModels,
  fauxProvider,
  fauxAssistantMessage as reply,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { renderModule } from '../renderAiTestModule.js'
import { executePiAgent } from '../piAgent.ts'
import * as settingsStore from '../../../lib/settingsStore.ts'
import * as categories from '../../../lib/aiIconCategories.ts'
import * as layoutStore from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import * as contracts from '../contracts/index.ts'
import * as effects from '../effects/index.ts'
import * as desktop from '../effects/desktop.ts'
import * as plans from '../plans/index.ts'
import * as journal from '../plans/journal.ts'
import * as layout from '../plans/layout.ts'
import * as preferences from '../preferences/index.ts'
import * as protocol from '../preview/protocol.ts'
import * as settings from '../settings/index.ts'
import * as web from '../web/index.ts'
import * as verification from '../web/verification.ts'
import * as evidence from '../web/evidence.ts'
import * as classification from './classification.ts'
import * as inventory from './inventory.ts'
import * as history from './history.ts'
import * as consumers from './consumers.ts'
import * as approval from './approval.ts'
import * as extensions from './extensions.ts'
import * as confirm from './confirm.ts'
import * as scope from './scope.ts'
import * as workspace from './workspace.ts'
import { captureEntry } from '../preview/entry.ts'
import { F1 } from '../contracts/tests/fixtures.ts'
import * as wallpaperHost from '../effects/wallpaperHost.ts'
import * as themePolicy from '../../../lib/themePolicy.ts'
import * as resourceScope from './resourceScope.ts'
import * as impacts from './impacts.ts'
import { protectionFlow } from './protectionFlow.js'
import { integrationFlow } from '../integration/launchpadFlow.js'
import * as resources from './resources.ts'
import * as webCandidates from './webCandidates.ts'
import * as reopen from './reopen.ts'
import { resourceFlow, resourceFixture } from './resourceFlow.js'
import { imageProof } from '../effects/proof.ts'
const globals = {
  crypto,
  structuredClone,
  AbortController,
  AbortSignal,
  window: { setTimeout, clearTimeout },
}
const settle = () => new Promise(setImmediate)
const item = key => ({ type: 'icon', key })
const group = (id, itemIds, name = '同名') => ({ id, name, icon: 'grid', itemIds })
const folder = {
  type: 'folder',
  id: 'tools',
  name: 'Tools',
  size: '1x1',
  children: ['git', 'vscode'],
}
const scroll = {
  items: [folder, item('steam'), item('browser'), item('pin')],
  slots: null,
  dockKeys: ['pin'],
  scrollGroups: [group('a', ['folder:tools', 'steam']), group('b', ['browser']), group('c', [])],
  scrollGroupItemsExplicit: true,
}
async function setup(t, mode = 'scroll', initial = scroll) {
  const db = new Map(),
    ipc = [],
    frames = [],
    usage = [],
    sent = []
  globalThis.window = {
    crypto,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true }),
  }
  const classes = new Set()
  globalThis.document = {
    documentElement: {
      classList: {
        add: key => classes.add(key),
        remove: key => classes.delete(key),
        contains: key => classes.has(key),
      },
    },
  }
  const { applyTheme, observedThemeMode } = renderModule(
    '../../lib/theme.ts',
    { '@/lib/settingsStore': settingsStore, './themePolicy': themePolicy },
    { document, window }
  )
  applyTheme('light')
  t.after(() => {
    delete globalThis.document
  })
  setLayoutHistoryPaused(true)
  const saved = {
    ...settings.settingDefaults,
    launchpadGridViewMode: mode,
    showHiddenIconsEntry: false,
    iconSize: 'medium',
    themeMode: 'light',
  }
  const icons = ['git', 'vscode', 'steam', 'browser', 'pin'].map(id => ({
    id,
    name: id,
    item_type: 'executable',
    path: `C:\\private\\${id}`,
    target_path: `C:\\hidden\\${id}.exe`,
  }))
  const state = {
    ...saved,
    icons,
    loading: false,
    error: null,
    async hydrateSettings() {
      Object.assign(state, saved)
    },
  }
  let reads = 0
  const fixture = resourceFixture(t, icons)
  const off = inventory.listenInventory(() => {
      reads++
      return state
    }),
    base = consumers.mainConsumers(
      () => state,
      () => false,
      () => true
    ),
    offConsumer = consumers.listenAssistantConsumers(
      consumers.afterPreview(
        {
          async refresh(keys) {
            Object.assign(state, saved)
            await base.refresh(keys.filter(k => k !== 'themeMode'))
            if (keys.includes('themeMode')) applyTheme(saved.themeMode)
          },
          effective: async key =>
            key === 'themeMode'
              ? observedThemeMode()
              : key === 'launchpadBackgroundImage'
                ? imageProof(state[key], state.launchpadBackgroundSource)
                : [
                      'showHiddenIconsEntry',
                      'launchpadOpenFocusTarget',
                      'autoExtractThemeColor',
                      'drawerModeEnabled',
                    ].includes(key)
                  ? state[key]
                  : base.effective(key),
        },
        () => fixture.preview,
        () => true
      )
    )
  t.after(() => {
    off()
    offConsumer()
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  mockIPC((cmd, a) => {
    ipc.push(cmd)
    fixture.observe?.(cmd, a)
    switch (cmd) {
      case 'plugin:store|load':
        return 1
      case 'plugin:store|get':
        return [saved[a.key], true]
      case 'plugin:store|set':
        saved[a.key] = a.value
        return
      case 'plugin:store|save':
      case 'plugin:event|emit':
        return
      case 'get_layout_payload':
        return db.get(a.key) ?? null
      case 'set_layout_payload':
        assert.equal(a.expectedRevision, JSON.parse(db.get(a.key) ?? '{}').revision ?? 0)
        db.set(a.key, a.payload)
        return
      case 'ai_memory':
        assert.equal(a.action, 'policy')
        if (fixture.policy) return structuredClone(fixture.policy)
        return { revision: 3, entries: [] }
      case 'get_builtin_icon_categories':
        return {
          entries: [
            { name: 'git', category: '开发工具' },
            { name: 'steam', category: '游戏' },
          ],
        }
      case 'get_desktop_tile_enabled':
        return a.onResult.onmessage({ Ok: false })
      case 'get_live_window_mode':
        return saved.windowMode
      case 'get_window_persistent_enabled':
        return saved.windowPersistent
      default:
        return fixture.invoke(cmd, a)
    }
  })
  await layoutStore.writePersistedLayout({ geometryKey: t.name, ...initial }, mode, 0, false)
  ipc.length = 0
  const handlers = new Map()
  const client = renderModule(
    './preview/client.ts',
    {
      '../settings/plan': settings,
      './protocol': protocol,
      '@tauri-apps/api/core': { invoke: async () => {} },
      '@tauri-apps/api/window': {
        getCurrentWindow: () => ({
          async listen(event, fn) {
            handlers.set(event, fn)
            return () => handlers.delete(event)
          },
          async emitTo(to, event, data) {
            assert.equal(to, 'main')
            frames.push(data)
            if (data.action === 'show') fixture.preview = true
            if (data.action === 'clear')
              setTimeout(() => {
                fixture.preview = false
              }, 10)
            const hello = event.endsWith(':hello')
            const action =
              data.action === 'measure'
                ? 'measured'
                : data.action === 'show'
                  ? 'ready'
                  : event.endsWith(':apply')
                    ? 'apply'
                    : null
            if (hello || action)
              queueMicrotask(() =>
                handlers.get(hello ? event : protocol.channel)?.({
                  payload: hello
                    ? { connection: data, epoch: 'host', seq: 0 }
                    : { ...data, action, measurement: F1.final.preview.measurement },
                })
              )
          },
        }),
      },
    },
    globals
  )
  const usageAccess = {
    ready: async () => true,
    port: {
      record: async e => {
        usage.push(e)
        return contracts.success(null)
      },
    },
  }
  const kv = new Map(),
    queries = []
  const webSettings = web.createWebSettings(
    {
      getItem: key => kv.get(key) ?? null,
      setItem: (k, v) => kv.set(k, v),
      removeItem: k => kv.delete(k),
    },
    {
      status: async () => ({ verified: true, keyConfigured: true }),
      async search(name, budget, signal) {
        queries.push(name)
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        return { sent: true, hits: [] }
      },
    }
  )
  const { createConversation } = renderModule(
    './conversation/controller.ts',
    {
      '@tauri-apps/api/event': { emitTo: async () => {} },
      '../effects/wallpaperHost': wallpaperHost,
      './resourceScope': resourceScope,
      './impacts': impacts,
      './resources': resources,
      './webCandidates': webCandidates,
      './reopen': reopen,
      './classification': classification,
      '../../../lib/aiIconCategories': categories,
      './inventory': inventory,
      './history': history,
      '../../../lib/settingsStore': settingsStore,
      '../../../lib/aiUsage': { usageSessionRef: async () => 'anon' },
      '../../settings/aiUsage/ready': { usageAccess },
      '../../icon-grid/services/layoutStore': layoutStore,
      '../contracts': contracts,
      '../effects': effects,
      '../effects/desktop': desktop,
      '../plans': plans,
      '../plans/journal': journal,
      '../plans/layout': layout,
      '../preferences': preferences,
      '../preview/client': client,
      '../preview/protocol': protocol,
      '../settings': settings,
      '../web': { ...web, createWebSettings: () => webSettings },
      '../web/verification': verification,
      '../web/evidence': evidence,
      './approval': approval,
      './consumers': consumers,
      './confirm': confirm,
      './extensions': extensions,
      './scope': scope,
      './workspace': workspace,
    },
    globals
  )
  const chat = createConversation()
  chat.switchSession('s')
  await settle()
  t.after(() => chat.release())
  const provider = fauxProvider(),
    models = createModels()
  models.setProvider(provider.provider)
  const { runner } = renderModule(
    './conversation/run.ts',
    {
      '../../settings/aiUsage/ready': { withConnectionUsage: fn => fn(usageAccess.port) },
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
    },
    globals
  )
  const run = runner(chat, false, {})
  const prompt = (text, responses, controller = new AbortController()) => {
    provider.setResponses(responses)
    return run(
      {
        sessionId: 's',
        requestId: crypto.randomUUID(),
        config: { model: 'demo', apiKey: 'mock', reasoningEffort: 'none' },
        messages: [
          { role: 'user', content: 'old unauthorized transcript' },
          { role: 'user', content: text },
        ],
      },
      controller
    )
  }
  const begin = async (text = '整理') => {
    const turn = await chat.begin(
      's',
      crypto.randomUUID(),
      new AbortController(),
      chat.get().selection,
      text
    )
    const { context, registry } = turn.runtime
    const call = (id, args) =>
      registry.execute(
        { id, version: 1, args },
        {
          context,
          signal: new AbortController().signal,
          callId: crypto.randomUUID(),
          confirmation: null,
        }
      )
    return { turn, context, call }
  }
  const apply = async () => {
    await chat.review('submit')
    await settle()
    assert.equal(chat.get().review, 'submit')
    await chat.confirm(chat.get().plan, [])
    assert.equal(chat.get().plan.state, 'applied', JSON.stringify(chat.get().error))
  }
  return {
    chat,
    restart() {
      chat.release()
      const next = createConversation()
      next.switchSession('s')
      t.after(() => next.release())
      return next
    },
    notice(payload) {
      handlers.get(protocol.channel)({ payload })
    },
    fixture,
    prompt,
    begin,
    apply,
    icons,
    ipc,
    frames,
    usage,
    sent,
    queries,
    webSettings,
    reads: () => reads,
    state,
    saved,
    layout: () => layoutStore.readLayoutStrict(mode),
  }
}
resourceFlow(setup)
protectionFlow(setup)
integrationFlow(setup)
test('P0-03: create, edit and reorder an empty group, then explicitly authorize its stable ID for whole-folder movement', async t => {
  const f = await setup(t)
  f.chat.choose({ kind: 'all', layoutMode: 'scroll' })
  const first = await f.begin('新建开发组')
  const created = await first.call('group.create', { name: 'Dev' })
  assert.ok(created.ok, JSON.stringify(created))
  const [id] = created.value.createdIds
  for (const [op, args] of [
    ['group.edit', { groupId: id, icon: 'code', name: '开发' }],
    ['group.reorder', { groupIds: [id, 'a', 'b', 'c'] }],
  ]) {
    const result = await first.call(op, args)
    assert.ok(result.ok, JSON.stringify(result))
  }
  await first.turn.finish(true)
  await f.apply()
  const original = await f.layout()
  assert.deepEqual(original.scrollGroups[0], { id, name: '开发', icon: 'code', itemIds: [] })
  assert.deepEqual(original.scrollGroups.slice(1), scroll.scrollGroups)
  const choice = captureEntry('scroll', 'a', [], { kind: 'folder', id: 'folder:tools' })
  f.chat.choose(choice, { destinationId: id })
  const next = await f.begin('移入开发')
  const moved = await next.call('group.move', { targetId: id, itemIds: ['folder:tools'] })
  assert.ok(moved.ok, JSON.stringify(moved))
  await next.turn.finish(true)
  await f.apply()
  const final = await f.layout()
  assert.deepEqual(final.scrollGroups[0].itemIds, ['folder:tools'])
  assert.deepEqual(final.items, original.items)
})
test('P0-03: captured whole folder, explicit same-name destination, narrow move, real preview handshake and commit', async t => {
  const f = await setup(t)
  const hint = captureEntry('scroll', 'a', [], { kind: 'folder', id: 'folder:tools' })
  f.chat.entry(hint)
  await f.chat.destinations()
  assert.deepEqual(
    [...f.chat.get().destinations].map(o => o.id),
    ['b', 'c']
  )
  f.chat.choose(hint, { destinationId: 'c' })
  const { turn, context, call } = await f.begin('把整个文件夹移动到指定组')
  assert.ok(!context.scope.allowedIds.includes('steam'))
  assert.ok(!context.scope.allowedIds.includes('b'))
  assert.equal((await call('group.move', { targetId: 'b', itemIds: ['folder:tools'] })).ok, false)
  const details = await call('assistant.selection', {})
  assert.equal(details.value.icons.length, 0)
  assert.equal(details.value.folder.id, 'folder:tools')
  const visible = turn.runtime.registry
    .list()
    .filter(info => context.scope.operations.includes(info.id))
  const move = `cap_${visible.findIndex(info => info.id === 'group.move') + 1}`
  await turn.finish(false)
  const tool = (name, args) => reply([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  await f.prompt('整夹移至所选分组', [
    tool('discover_tools', { query: 'group.move' }),
    tool(move, { targetId: 'c', itemIds: ['folder:tools'] }),
    reply('review'),
  ])
  assert.ok(f.chat.get().plan, JSON.stringify(f.chat.get().error))
  assert.match(JSON.stringify(f.sent), /group.move/)
  assert.doesNotMatch(JSON.stringify(f.sent), /private|vscode|steam/)
  assert.deepEqual((await f.layout()).scrollGroups, scroll.scrollGroups)
  await f.apply()
  const live = await f.layout()
  assert.deepEqual(
    live.scrollGroups.map(g => g.itemIds),
    [['steam'], ['browser'], ['folder:tools']]
  )
  assert.deepEqual(live.items.find(i => i.type === 'folder').children, folder.children)
  assert.deepEqual(live.dockKeys, ['pin'])
  assert.ok(!f.ipc.includes('get_icon_manager_items'))
})
test('Explicit folder rename keeps identity and members; same-name shortcut replacement invalidates submission', async t => {
  const f = await setup(t)
  f.chat.entry(captureEntry('scroll', 'a', [], { kind: 'folder', id: 'folder:tools' }))
  const { turn, call } = await f.begin('只改名')
  assert.equal((await call('folder.rename', { folderId: 'folder:tools', name: '工具' })).ok, true)
  await turn.finish(true)
  f.icons[0].target_path = 'D:\\changed.exe'
  await f.chat.review('submit')
  await settle()
  await f.chat.confirm(f.chat.get().plan, [])
  assert.equal(f.chat.get().error, 'conflict')
  assert.equal((await f.layout()).items.find(i => i.type === 'folder').name, 'Tools')
})
test('P0-05: captured paged multi-selection sorts only selected anchors and cannot access adjacent names', async t => {
  const f = await setup(t, 'paged', {
    ...F1.initial.paged,
    columns: 6,
    pageSize: 24,
    geometryKey: 'small',
  })
  f.chat.entry(captureEntry('paged', 'page-0', ['git', 'vscode']))
  const { turn, call } = await f.begin('只排版')
  const info = await call('assistant.selection', {})
  assert.deepEqual(
    info.value.icons.map(i => i.id),
    ['git', 'vscode']
  )
  assert.equal((await call('layout.arrange', { priority: ['browser'] })).ok, false)
  const result = await call('layout.arrange', { priority: ['git', 'vscode'] })
  assert.ok(result.ok, JSON.stringify(result))
  await turn.finish(true)
  await f.apply()
  assert.deepEqual((await f.layout()).slots.slice(0, 4), ['git', 'vscode', 'steam', 'browser'])
})
test('runner keeps sanitized completed Q&A in the actual same-scope model payload only; ordinary chat never asks for inventory', async t => {
  const f = await setup(t)
  await f.prompt('first topic', [reply('first answer')])
  await f.prompt('continue', [reply('second answer')])
  assert.match(JSON.stringify(f.sent[1]), /first answer/)
  assert.doesNotMatch(JSON.stringify(f.sent), /old unauthorized/)
  assert.equal(f.reads(), 0)
  f.chat.choose({ kind: 'chat' })
  await f.prompt('fresh', [reply('ok')])
  assert.doesNotMatch(JSON.stringify(f.sent[2]), /second answer/)
  assert.equal(f.reads(), 0)
})
test('Settings entry through W04 and W05 reads actual consumer state; preview and cancellation do not write settings', async t => {
  const f = await setup(t)
  f.chat.entry({ kind: 'item', source: 'settings', key: 'iconSize' })
  const { call, turn } = await f.begin('小图标')
  const result = await call('settings.plan', {
    changes: [{ op: 'set', key: 'iconSize', value: 'small' }],
  })
  assert.ok(result.ok, JSON.stringify(result))
  await turn.finish(true)
  assert.equal(f.ipc.includes('plugin:store|set'), false)
  assert.equal(f.state.iconSize, 'medium')
  assert.equal(f.reads(), 0)
  await f.apply()
  assert.equal(f.state.iconSize, 'small')
  assert.equal(f.saved.iconSize, 'small')
})
test('W06 corrections stop the existing batch immediately, ignore late dispatch and never reuse consent', async t => {
  const f = await setup(t, 'scroll', F1.initial.scroll)
  f.icons[0].name = 'DBeaver'
  f.icons[1].name = 'Blender'
  const config = f.webSettings.config()
  f.webSettings.configure('ask', { ...config.budget, concurrency: 1 }, config.version)
  f.chat.choose({ kind: 'all', layoutMode: 'scroll' }, { web: true })
  const pending = f.begin('按用途整理')
  const q = await Promise.race([
    new Promise(resolve => {
      const off = f.chat.subscribe(() => {
        if (f.chat.get().question) {
          off()
          resolve(f.chat.get().question)
        }
      })
    }),
    pending.then(() => null),
  ])
  assert.ok(q, JSON.stringify(f.chat.get()))
  f.chat.answer({ ...q, kind: 'select', optionIds: q.options.map(o => o.id) })
  const { turn, context } = await pending
  turn.onControl({ steer: () => true })
  const panel = f.chat.get().web,
    list = panel.task.consent().queries
  assert.equal(list.length, 2)
  assert.equal(panel.task.approve(list.map(o => o.queryId)).ok, true)
  const job = panel.task.run(panel.request)
  await settle()
  assert.equal(f.queries.length, 1)
  assert.ok(f.chat.steer('不要联网'))
  await job
  await panel.task.flushUsage()
  assert.equal(f.queries.length, 1)
  assert.equal(panel.task.live(), false)
  assert.ok(f.usage.length)
  assert.ok(f.usage.every(e => e.taskId === context.taskId))
  await turn.finish(true)
  const next = await f.begin('只排版')
  assert.equal(f.chat.get().web, undefined)
  assert.equal((await next.call('web.lookup', { objectId: 'git' })).ok, false)
  await next.turn.finish(false)
})
test('Real classification tool accepts strong labels, leaves unknowns in place and respects deleted names and user corrections', async t => {
  const f = await setup(t, 'scroll', F1.initial.scroll)
  f.chat.choose({ kind: 'all', layoutMode: 'scroll' })
  const { turn, call } = await f.begin()
  const result = await call('group.plan', {
    source: 'purpose',
    itemIds: ['git', 'steam', 'browser'],
  })
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(result.value.unresolved, ['browser'])
  await turn.finish(true)
  const view = f.frames.findLast(x => x.action === 'show')
  assert.deepEqual(
    view.preview.draft.scrollGroups.map(g => g.name),
    ['常用', '开发工具', '游戏']
  )
  await f.chat.dismiss()
  assert.equal(f.chat.get().plan.state, 'cancelled')
  assert.equal((await f.layout()).scrollGroups.length, 1)
  const ctx = turn.runtime.context
  const data = classification.classifications(
    { icons: f.icons, layout: F1.initial.scroll, mode: 'scroll' },
    ctx,
    {
      revision: 1,
      labels: [],
      entries: [{ name: 'git', category: '自定义' }],
      deletedBuiltinNames: ['steam'],
    },
    [
      { name: 'steam', category: '游戏' },
      { name: 'git', category: '工具' },
    ]
  )
  assert.deepEqual(data.classification, [{ id: 'git', category: '自定义', purpose: '自定义' }])
})
test('Only explicit linked setting permission can expand item scope, and clearing scope revokes live tools', async t => {
  const f = await setup(t)
  const choice = { kind: 'item', source: 'settings', key: 'searchShortcut' }
  f.chat.entry(choice)
  const first = await f.begin('快捷键')
  assert.equal(first.context.scope.allowedIds.includes('launchpadShortcut'), false)
  assert.equal(
    (
      await first.call('settings.plan', {
        changes: [{ op: 'set', key: 'searchShortcut', value: 'Ctrl+P' }],
      })
    ).ok,
    false
  )
  f.chat.choose(choice, { related: ['launchpadShortcut'] })
  assert.equal((await first.call('settings.query', {})).ok, false)
  const next = await f.begin('快捷键')
  assert.ok(next.context.scope.allowedIds.includes('launchpadShortcut'))
  await next.turn.finish(false)
})
test('P0-05: narrow paged folder creation keeps all other anchors while suggestion mode refuses staging', async t => {
  const f = await setup(t, 'paged', {
    ...F1.initial.paged,
    columns: 6,
    pageSize: 24,
    geometryKey: 'small',
  })
  const choice = captureEntry('paged', 'page-0', ['git', 'vscode'])
  f.chat.choose(choice, { suggest: true })
  const args = { name: 'Dev', itemIds: ['git', 'vscode'] },
    trial = await f.begin()
  assert.equal((await trial.call('folder.create', args)).ok, false)
  await trial.turn.finish(true)
  f.chat.choose(choice, { suggest: false })
  const { call, turn } = await f.begin()
  const result = await call('folder.create', args)
  assert.ok(result.ok, JSON.stringify(result))
  await turn.finish(true)
  await f.apply()
  const live = await f.layout()
  assert.equal(live.items.filter(i => i.type === 'folder').length, 1)
  assert.deepEqual(live.slots.slice(2, 4), ['steam', 'browser'])
})
test('A real queued task is consumed once; switching entry invalidates the captured generation', async t => {
  const f = await setup(t)
  const { useQueuedPrompts } = renderModule('./useQueuedPrompts.ts', {
    react: {
      useRef: current => ({ current }),
      useCallback: fn => fn,
      useState: x => [x, () => {}],
    },
  })
  const completed = Promise.withResolvers(),
    calls = []
  const queue = useQueuedPrompts(async item => {
    calls.push(item)
    await f.prompt(item, [reply('ok')])
    if (item === 'two') completed.resolve()
    return true
  })
  const before = f.chat.get().selection
  queue.enqueue('one')
  queue.enqueue('two')
  void queue.drain()
  await completed.promise
  assert.deepEqual(calls, ['one', 'two'])
  assert.equal(f.sent.length, 2)
  f.chat.choose({ kind: 'settings' })
  await assert.rejects(
    f.chat.begin('s', 'stale', new AbortController(), before, 'do not submit'),
    /conflict/
  )
})
test('Real W01 steering during clarification is separate from follow-up and drops stale context', async t => {
  const f = await setup(t)
  const tool = (name, args) => reply([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  const q = Promise.withResolvers()
  const off = f.chat.subscribe(() => {
    if (f.chat.get().question) q.resolve(f.chat.get().question)
  })
  const pending = f.prompt('ask me', [
    tool('discover_tools', { query: 'assistant.ask' }),
    tool('cap_2', { prompt: 'Choose', labels: ['a', 'b'], multiple: false }),
    reply('done'),
  ])
  const question = await q.promise
  off()
  assert.ok(f.chat.steer('不要联网'))
  f.chat.answer({ ...question, kind: 'skip' })
  await pending
  assert.match(JSON.stringify(f.sent), /不要联网/)
  assert.equal(f.chat.get().active, false)
})
test('P0-02: current group arrangement protects the existing folder, inactive group and Dock', async t => {
  const initial = structuredClone(scroll)
  initial.scrollGroups[0].itemIds.push('browser')
  initial.scrollGroups[1].itemIds = []
  const f = await setup(t, 'scroll', initial)
  f.chat.entry(captureEntry('scroll', 'a', []))
  const { turn, call } = await f.begin('只整理这里')
  const info = await call('assistant.selection', {})
  assert.deepEqual(
    info.value.icons.map(i => i.id),
    ['steam', 'browser']
  )
  assert.equal((await call('layout.arrange', { groupIds: ['b'] })).ok, false)
  const arranged = await call('layout.arrange', { groupIds: ['a'], priority: ['browser', 'steam'] })
  assert.ok(arranged.ok, JSON.stringify(arranged))
  await turn.finish(true)
  await f.apply()
  const actual = await f.layout()
  assert.deepEqual(actual.scrollGroups[0].itemIds, ['folder:tools', 'browser', 'steam'])
  assert.deepEqual(actual.scrollGroups.slice(1), initial.scrollGroups.slice(1))
  assert.deepEqual(actual.dockKeys, initial.dockKeys)
})
test('Bound clarification waits for an answer and carries no approval', async t => {
  const f = await setup(t)
  const tool = (name, args) => reply([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  const pending = f.prompt('ask me', [
    tool('discover_tools', { query: 'assistant.ask' }),
    tool('cap_2', { prompt: 'Choose', labels: ['one', 'two'], multiple: false }),
    reply('done'),
  ])
  for (let i = 0; i < 20 && !f.chat.get().question; i++) await settle()
  const q = f.chat.get().question
  assert.ok(q)
  f.chat.answer({ taskId: q.taskId, questionId: q.questionId, kind: 'select', optionIds: ['1'] })
  await pending
  assert.equal(f.chat.get().question, undefined)
  assert.equal(f.chat.get().plan, null)
})
