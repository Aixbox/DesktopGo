import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { loadAiOrganizeSessions, saveAiOrganizeSessions } from '../../lib/aiOrganizeSessions.ts'
import { createAiReplyStream } from './aiReplyStream.ts'
import * as agentContext from './agentContext.ts'
import { renderModule } from './renderAiTestModule.js'
import * as toolLabels from '../chat/toolLabels.ts'
import * as appearancePolicy from '../../lib/appearancePolicy.ts'
import * as folderMaterialPolicy from '../../lib/folderMaterialPolicy.ts'
import * as themePolicy from '../../lib/themePolicy.ts'
import * as windowPersistent from '../../lib/windowPersistent.ts'

const require = createRequire(import.meta.url)

function traceMarkup(message, liveParts, expanded = true) {
  const { ChatAgentTrace } = renderModule('../chat/ChatAgentTrace.tsx', {
    react: expanded ? require('react') : { useState: () => [false, () => {}] },
    'lucide-react': { ChevronDown: () => null },
    '../ai/aiOrganizePanelModel': { formatAiDuration: () => '' },
    '../ai/AiMarkdown': {
      AiMarkdown: ({ content, variant = 'answer' }) =>
        createElement('p', { 'data-variant': variant }, content),
    },
    './ChatTool': {
      ChatToolRecord: ({ record }) => createElement('div', null, record.resultText ?? record.name),
    },
    './ChainOfThought': { ChainOfThought: ({ text }) => createElement('div', null, text) },
  })
  return renderToStaticMarkup(createElement(ChatAgentTrace, { message, liveParts }))
}

function renderTrace(message, liveParts) {
  const html = traceMarkup(message, liveParts)
  return Array.from(html.matchAll(/>([^<>]+)</g), match => match[1])
}

test('the conversation bar shows only measured context and totals count every turn', () => {
  const { AiInspector } = renderModule('./AiInspector.tsx', {
    react: require('react'),
    'lucide-react': { CircleGauge: () => null, Brain: () => null, X: () => null },
    '../ui/button': { Button: 'button' },
    '../../lib/aiModelProfile': {
      resolveModelProfile: config =>
        config.unknown
          ? { contextWindow: 8192, source: 'estimate' }
          : { contextWindow: 200000, source: 'provider' },
    },
    './agentContext': agentContext,
    '@/lib/i18n': {
      translate: (text, params) => text.replace(/[{](\w+)[}]/g, (_, key) => params[key]),
    },
  })
  const usage = {
    ...agentContext.initialUsage({ id: 'demo', contextWindow: 200000 }),
    contextTokens: 3077,
    systemTokens: 1700,
    contextEstimated: false,
    totalTokens: 19521,
    inputTokens: 18000,
    outputTokens: 1521,
    cachedTokens: 3000,
    requests: 7,
  }
  const session = {
    messages: [
      { role: 'user', content: '上次整理' },
      {
        role: 'assistant',
        status: 'success',
        content: '已整理',
        usage: {
          ...usage,
          model: 'previous',
          inputTokens: 2000,
          outputTokens: 200,
          cachedTokens: 1000,
          totalTokens: 2200,
          requests: 2,
        },
      },
      { role: 'user', content: '整理' },
      { role: 'assistant', status: 'success', content: 'done', usage },
    ],
  }
  const render = (live, unknown = false) =>
    renderToStaticMarkup(
      createElement(AiInspector, {
        config: { model: 'demo', unknown },
        usage: live,
        session,
        inspector: 'usage',
      })
    )
  const legacy = render()
  assert.match(legacy, /<dialog[^>]*window-portal-overlay[^>]*backdrop:bg-transparent/)
  assert.doesNotMatch(legacy, /<dialog[^>]*shadow-xl/)
  assert.match(legacy, /<dialog[^>]*><div[^>]*overflow-y-auto[^>]*shadow-xl/)
  assert.match(legacy, /上下文 1.5%/)
  assert.match(legacy, /<progress[^>]*aria-label="上下文"[^>]*max="200000"[^>]*value="3077"/)
  assert.doesNotMatch(legacy, /估算|临时工具结果|模型请求占用/)
  for (const contextEstimated of [true, undefined]) {
    const pending = render({ ...usage, contextEstimated })
    assert.match(pending, /上下文 1.5%/)
    const missing = render({ ...usage, model: 'unmeasured', contextEstimated })
    assert.match(missing, /上下文 —/)
    assert.match(missing, /等待当前模型上报完整用量/)
    assert.doesNotMatch(missing, /<progress|估算/)
  }
  const unknownLimit = render(undefined, true)
  assert.ok(unknownLimit.includes(usage.contextTokens.toLocaleString() + ' Token'))
  assert.match(unknownLimit, /窗口上限未知/)
  assert.doesNotMatch(unknownLimit, /<progress|8,192|8192/)
  const live = render({ ...usage, contextTokens: 10000 })
  assert.match(live, /上下文 5%/)
  assert.match(live, /10k\/200k \(5%\)/)
  const compact = render({ ...usage, contextTokens: 37900 })
  assert.match(compact, /37.9k\/200k \(19%\)/)
  assert.equal((compact.match(/<progress/g) ?? []).length, 1)
  session.messages[3].content = '回复'.repeat(500)
  const finished = render()
  assert.match(finished, /上下文 1.5%/)
  assert.doesNotMatch(finished, /会话保留|估算/)
  assert.match(finished, /会话对话轮数<\/dt><dd[^>]*>2<\/dd>/)
  assert.match(finished, /会话模型请求次数<\/dt><dd[^>]*>9<\/dd>/)
  assert.match(finished, /缓存命中率<\/dt><dd[^>]*>20.0%<\/dd>/)
  assert.ok(finished.includes((21721).toLocaleString()))
  assert.ok(finished.includes((20000).toLocaleString()))
  assert.ok(finished.includes((1721).toLocaleString()))
  assert.ok(finished.includes(usage.contextTokens.toLocaleString()))
})

test('tool cards stay between text blocks when results arrive out of order, at checkpoints and after reopening', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let saved
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') saved = args.payload
    else return saved
  })
  const frames = []
  const stream = createAiReplyStream(frame => frames.push(frame))
  const tool = (phase, toolCallId, detail) =>
    stream.push({ phase, toolName: 'search_icons', toolCallId, detail })
  const text = token => stream.push({ phase: 'token', token })
  text('先')
  text('查找')
  tool('toolPending', 'first')
  text('再查一次')
  tool('toolPending', 'second')
  tool('toolCall', 'first', 'query A')
  tool('toolCall', 'second', 'query B')
  tool('toolResult', 'second', 'B')
  const checkpoint = stream.snapshot()
  assert.deepEqual(renderTrace({}, frames.at(-1).parts), [
    '执行过程',
    '先查找',
    'search_icons',
    '再查一次',
    'B',
  ])
  tool('toolResult', 'first', 'A')
  stream.push({ phase: 'reasoningToken', token: '核对结果' })
  text('完成')
  assert.deepEqual(renderTrace({}, frames.at(-1).parts), [
    '执行过程',
    '先查找',
    'A',
    '再查一次',
    'B',
    '核对结果',
    '完成▍',
  ])
  const message = {
    id: 'm',
    role: 'assistant',
    content: stream.answer(),
    status: 'success',
    ...stream.finish(),
  }
  await saveAiOrganizeSessions([
    { id: 'session', title: 'Test', snapshots: [], messages: [message] },
  ])
  const [session] = await loadAiOrganizeSessions()
  assert.deepEqual(renderTrace(session.messages[0]), [
    '执行过程',
    '先查找',
    'A',
    '再查一次',
    'B',
    '核对结果',
    '最终回复',
    '完成',
  ])
  assert.deepEqual(renderTrace(checkpoint), ['执行过程', '先查找', 'search_icons', '再查一次', 'B'])
  assert.equal(session.messages[0].content, '先查找再查一次完成')
})

test('a tool-only reply keeps its fallback text, and legacy history shows each detail just once', () => {
  const record = { id: '1', name: 'icons_list', resultText: '图标' }
  const message = { role: 'assistant', content: '已生成草稿。' }
  assert.deepEqual(renderTrace({ ...message, parts: [{ type: 'tool', record }] }), [
    '执行过程',
    '图标',
    '最终回复',
    '已生成草稿。',
  ])
  assert.deepEqual(
    renderTrace({
      ...message,
      reasoning: '摘要',
      reasoningSegments: [{ text: '摘要', beforeToolId: '1' }],
      toolCalls: [record],
    }),
    ['执行过程', '摘要', '图标', '最终回复', '已生成草稿。']
  )
})

test('activity folds independently of the final answer and unfinished replies are not labelled complete', () => {
  const message = {
    status: 'success',
    content: '先查找\n\n已整理',
    parts: [
      { type: 'reasoning', text: '核对分类' },
      { type: 'text', text: '先查找' },
      {
        type: 'tool',
        record: { id: 'call', name: 'organize_icons', state: 'success', resultText: '分组结果' },
      },
      { type: 'text', text: '已整理' },
    ],
  }
  const expanded = traceMarkup(message)
  assert.match(
    expanded,
    /核对分类.*data-variant="progress">先查找.*分组结果.*最终回复.*data-variant="answer">已整理/
  )
  const collapsed = traceMarkup(message, undefined, false)
  assert.doesNotMatch(collapsed, /核对分类|先查找|分组结果/)
  assert.match(collapsed, /data-variant="answer">已整理/)
  assert.doesNotMatch(traceMarkup({ ...message, status: 'interrupted' }), /最终回复/)
  assert.doesNotMatch(traceMarkup({ ...message, status: 'failed' }), /最终回复/)
  assert.deepEqual(renderTrace({ status: 'success', content: '你好' }), ['你好'])
})

test('AI opens once in an independent webview and then restores the same window', async () => {
  const calls = []
  let instance
  class WebviewWindow {
    static async getByLabel(label) {
      assert.equal(label, 'ai')
      return instance
    }
    unminimize() {
      calls.push('restore')
    }
    show() {
      calls.push('show')
    }
  }
  const { useOpenAiWindow } = renderModule('./useOpenAiWindow.ts', {
    react: { useCallback: callback => callback, useRef: current => ({ current }) },
    '../ui/toast': { useToast: () => ({ error: assert.fail }) },
    '@tauri-apps/api/webviewWindow': { WebviewWindow },
    '@tauri-apps/api/core': {
      invoke(command, args) {
        if (command === 'create_ai_window') instance = new WebviewWindow()
        calls.push([command, args.title ?? args.label])
      },
    },
  })
  const open = useOpenAiWindow()
  await Promise.all([open(), open()])
  await open()
  assert.deepEqual(calls, [
    ['create_ai_window', 'DesktopGo · AI 智能整理'],
    'restore',
    'show',
    ['activate_window', 'ai'],
  ])
})

function windowAppearanceFixture(overrides) {
  const calls = []
  const reads = []
  const listeners = new Map()
  const colors = new Map()
  const classes = new Set()
  const root = {
    dataset: {},
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    style: {
      setProperty: (key, value) => colors.set(key, value),
      removeProperty: key => colors.delete(key),
    },
  }
  const saved = {
    themeMode: 'dark',
    themeAccentColor: '#2563eb',
    selectedForegroundTone: 'white',
    folderMaterial: 'glass',
    ...overrides,
  }
  const settings = {
    getSetting: async key => {
      reads.push(key)
      return saved[key]
    },
  }
  const media = {
    matches: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
  }
  const globals = {
    document: { documentElement: root },
    window: { matchMedia: () => media, dispatchEvent() {} },
    CustomEvent,
    console: { error: (...args) => calls.push(args[0]) },
  }
  const theme = renderModule(
    '../../lib/theme.ts',
    { '@/lib/settingsStore': settings, './themePolicy': themePolicy },
    globals
  )
  const appearance = renderModule(
    '../../lib/appearance.ts',
    {
      './settingsStore': settings,
      './appearancePolicy': appearancePolicy,
      './folderMaterialAppearance': renderModule(
        '../../lib/folderMaterialAppearance.ts',
        { './folderMaterialPolicy': folderMaterialPolicy },
        globals
      ),
    },
    globals
  )
  return {
    calls,
    reads,
    saved,
    media,
    colors,
    classes,
    root,
    listeners,
    theme,
    appearance,
    globals,
  }
}

function mountAiWindow(overrides = {}, isMaximized = false) {
  const fixture = windowAppearanceFixture(overrides)
  const { calls, classes, colors, listeners, theme, appearance, globals } = fixture
  const chat = {
    label: 'ai',
    show: async () => calls.push(['show', classes.has('dark'), colors.get('--primary')]),
    listen: async (name, callback) => {
      listeners.set(name, callback)
      return () => listeners.delete(name)
    },
    onFocusChanged: callback => chat.listen('focus', callback),
  }
  let dispose
  const { default: AiOrganizeWindow } = renderModule(
    './AiOrganizeWindow.tsx',
    {
      react: {
        useEffect: effect => (dispose = effect()),
        useRef: current => ({ current }),
        useState: initial => [initial, () => {}],
      },
      '@tauri-apps/api/window': { getCurrentWindow: () => chat },
      '@tauri-apps/api/core': { invoke: (command, args) => calls.push([command, args.label]) },
      '@/lib/appearance': appearance,
      '@/lib/i18n': { translate: text => text, useI18n() {} },
      '@/lib/theme': theme,
      '@/lib/windowPersistent': windowPersistent,
      '@/stores/iconStore': {
        useIconStore: () => ({
          hydrateSettings: async () => {},
          fetchIcons: () => new Promise(() => {}),
        }),
      },
      '../ui/useWindowFrame': { useWindowFrame: () => ({ isMaximized }) },
      '../ui/WindowTitlebar': { WindowTitlebar: 'header' },
    },
    globals
  )
  const tree = AiOrganizeWindow()
  return {
    ...fixture,
    tree,
    dispose,
    notify: (payload = {}) =>
      listeners.get(windowPersistent.MAIN_WINDOW_APPEARANCE_SYNC_EVENT)({ payload }),
  }
}

const settleWindow = () => new Promise(resolve => setImmediate(resolve))

test('AI applies its saved colors before showing the shared frame without waiting for icons', async () => {
  const pending = Promise.withResolvers()
  const { tree, calls, reads, dispose } = mountAiWindow({ themeMode: pending.promise })
  assert.equal(tree.props['data-window-expanded'], false)
  assert.ok(tree.props.className.includes('settings-shell'))
  assert.equal(tree.props.children[0].props.children.type, 'header')
  await settleWindow()
  assert.deepEqual(calls, [])
  pending.resolve('dark')
  await settleWindow()
  assert.deepEqual(calls, [
    ['show', true, '#2563eb'],
    ['activate_window', 'ai'],
  ])
  assert.ok(!reads.includes('launchpadBackgroundImage'))
  dispose()
  const maximized = mountAiWindow({}, true)
  assert.equal(maximized.tree.props['data-window-expanded'], true)
  maximized.dispose()
  await settleWindow()
  assert.deepEqual(maximized.calls, [])
})

test('AI still shows the saved theme if the accent cannot be loaded', async () => {
  const view = mountAiWindow({ themeAccentColor: Promise.reject(new Error('unavailable')) })
  await settleWindow()
  assert.deepEqual(view.calls, [
    'Failed to sync AI window appearance:',
    ['show', true, undefined],
    ['activate_window', 'ai'],
  ])
  view.saved.themeAccentColor = '#0f766e'
  view.notify()
  await settleWindow()
  assert.equal(view.colors.get('--primary'), '#0f766e')
  view.dispose()
})

test('AI adopts presets live, follows the system only in auto mode and refreshes on focus', async () => {
  const view = mountAiWindow()
  await settleWindow()
  const { saved, media, classes, colors, listeners } = view
  assert.ok(classes.has('dark'))
  assert.equal(colors.get('--primary-foreground'), '#ffffff')
  Object.assign(saved, {
    themeMode: 'light',
    themeAccentColor: '#facc15',
    selectedForegroundTone: 'black',
    folderMaterial: 'coloros',
  })
  view.notify()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  assert.equal(colors.get('--primary'), '#facc15')
  assert.equal(colors.get('--primary-foreground'), '#111827')
  assert.equal(view.root.dataset.folderMaterial, 'coloros')
  media.matches = true
  listeners.get('change')()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  saved.themeMode = 'system'
  view.notify()
  await settleWindow()
  assert.ok(classes.has('dark'))
  media.matches = false
  listeners.get('change')()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  saved.themeMode = 'dark'
  listeners.get('focus')({ payload: true })
  await settleWindow()
  assert.ok(classes.has('dark'))
  assert.equal(view.calls.length, 2)
  view.dispose()
  await settleWindow()
  assert.equal(listeners.size, 0)
})

test('AI ignores old appearance reads and icon-only updates without reopening the window', async () => {
  const pending = Promise.withResolvers()
  const view = mountAiWindow({ themeMode: pending.promise })
  view.saved.themeMode = 'light'
  view.notify()
  await settleWindow()
  const count = view.reads.length
  view.notify({ iconOpacity: 0.5 })
  pending.resolve('dark')
  await settleWindow()
  assert.equal(view.reads.length, count)
  assert.ok(!view.classes.has('dark'))
  assert.deepEqual(view.calls, [
    ['show', false, '#2563eb'],
    ['activate_window', 'ai'],
  ])
  view.dispose()
})

test('custom titlebar handles window actions without dragging buttons or menus', async () => {
  const calls = []
  let maximized = false
  let resized
  let cleanup
  class Element {
    constructor(selector) {
      this.selector = selector
    }
    closest(selectors) {
      return selectors.includes(this.selector) ? this : null
    }
  }
  const chat = {
    isMaximized: async () => maximized,
    onResized: async callback => {
      resized = callback
      return () => calls.push('unsubscribe')
    },
    toggleMaximize: async () => {
      maximized = !maximized
      calls.push('toggle')
    },
    startDragging: async () => calls.push('drag'),
    minimize: async () => calls.push('minimize'),
    close: async () => calls.push('close'),
  }
  let expanded = false
  const { useWindowFrame } = renderModule(
    '../ui/useWindowFrame.ts',
    {
      react: {
        useCallback: callback => callback,
        useState: () => [expanded, value => (expanded = value)],
        useEffect: effect => (cleanup = effect()),
      },
      '@tauri-apps/api/window': { getCurrentWindow: () => chat },
    },
    { Element }
  )
  const { WindowTitlebar } = renderModule('../ui/WindowTitlebar.tsx', {
    'lucide-react': { Copy: 'restore', Minus: 'minimize', Square: 'maximize', X: 'close' },
  })
  const frame = useWindowFrame()
  const header = WindowTitlebar({ frame })
  const buttons = header.props.children[1].props.children.map(item => item.type(item.props))
  assert.deepEqual(
    Array.from(buttons, button => button.props.title),
    ['最小化', '最大化', '关闭']
  )
  for (const selector of ['button', '[data-no-window-drag="true"]']) {
    header.props.onPointerDown({ button: 0, target: new Element(selector) })
    header.props.onDoubleClick({ target: new Element(selector) })
  }
  const target = new Element('header')
  header.props.onPointerDown({ button: 2, target })
  header.props.onPointerDown({ button: 0, target })
  header.props.onDoubleClick({ target })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(expanded, true)
  const restored = WindowTitlebar({ frame: { ...frame, isMaximized: expanded } })
  assert.equal(restored.props.children[1].props.children[1].props.label, '还原窗口')
  maximized = false
  resized()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(expanded, false)
  for (const button of buttons) button.props.onClick()
  cleanup()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['drag', 'toggle', 'minimize', 'toggle', 'close', 'unsubscribe'])
})

test('AI header opens the model configuration directly without returning to the launcher', async () => {
  const calls = []
  const { AiOrganizePanelHeaderActions } = renderModule('./AiOrganizePanelHeaderActions.tsx', {
    'lucide-react': { History: 'history', Plus: 'plus', Settings2: 'settings' },
    '@tauri-apps/api/core': {
      invoke: async (command, input) => calls.push([command, input?.tab, input?.returnToMain]),
    },
    '../ui/toast': { useToast: () => ({ error: assert.fail }) },
  })
  const actions = AiOrganizePanelHeaderActions({})
  const button = actions.props.children.find(child => child.props['aria-label'] === '模型配置')
  button.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [
    ['create_settings_window', 'ai', false],
    ['activate_settings_window', undefined, undefined],
  ])
})

test('plan details stay closed until explicitly opened and the header action edits independently', () => {
  const calls = []
  let expanded
  const { AiOrganizeMessagePreview } = renderModule('./AiOrganizeMessagePreview.tsx', {
    react: {
      useId: () => 'plan-details',
      useState: initial => {
        expanded ??= initial
        return [
          expanded,
          update => {
            expanded = update(expanded)
          },
        ]
      },
    },
    'lucide-react': require('lucide-react'),
    '../ui/button': { Button: 'button' },
    './AiOrganizeSnapshotPreview': {
      AiOrganizeSnapshotPreview: ({ canEdit }) => (canEdit ? 'Editable groups' : 'Group details'),
    },
    './aiOrganizePanelModel': { formatSessionTime: () => '10:00' },
  })
  const snapshot = { id: 'plan', groups: [{ icon_keys: ['one', 'two'] }] }
  const render = (extra = {}) => {
    const tree = AiOrganizeMessagePreview({
      snapshot,
      snapshotIndex: 0,
      isActive: true,
      phase: 'preview',
      groups: [{ iconKeys: ['one', 'two'] }],
      onInsertEditCommand: plan => calls.push(['edit', plan.id]),
      onExitEditSnapshot: id => calls.push(['exit', id]),
      onArrangeLayout: mode => calls.push([mode]),
      ...extra,
    })
    const [header, body] = tree.props.children
    const [toggle, action] = header.props.children
    assert.equal(toggle.props['aria-controls'], body.props.id)
    assert.equal(toggle.props['aria-expanded'], !body.props.hidden)
    return { toggle: toggle.props, action: action.props, html: renderToStaticMarkup(tree) }
  }
  const initial = render()
  assert.equal(initial.toggle['aria-expanded'], false)
  assert.match(initial.html, /整理方案/)
  assert.match(initial.html, /修改布局/)
  assert.doesNotMatch(initial.html, /Group details/)
  initial.action.onClick()
  const editing = render({ editingSnapshotId: 'plan' })
  assert.equal(editing.toggle['aria-expanded'], false)
  assert.match(editing.html, /退出修改/)
  editing.toggle.onClick()
  const opened = render({ editingSnapshotId: 'plan' })
  assert.match(opened.html, /Editable groups/)
  assert.match(opened.html, /紧凑排列/)
  assert.match(opened.html, /智能排版/)
  const paged = render({ paged: true })
  assert.match(paged.html, /四区排版/)
  assert.match(paged.html, /首页只放文件夹/)
  assert.doesNotMatch(opened.html, /首页只放文件夹/)
  assert.doesNotMatch(render({ phase: 'applying' }).html, /紧凑排列/)
  opened.action.onClick()
  const historical = render({ isActive: false })
  assert.match(historical.html, /Group details/)
  assert.match(historical.html, /在启动台预览/)
  assert.doesNotMatch(historical.html, /紧凑排列/)
  historical.toggle.onClick()
  assert.equal(render().toggle['aria-expanded'], false)
  assert.equal(render({ phase: 'applying' }).action.disabled, true)
  assert.equal(render({ phase: 'loading' }).action.disabled, true)
  assert.deepEqual(calls, [
    ['edit', 'plan'],
    ['exit', 'plan'],
  ])
})

test('tool rows disclose available details only and distinguish pending, failed and completed calls', () => {
  const { ChatToolRecord } = renderModule('../chat/ChatTool.tsx', {
    'lucide-react': require('lucide-react'),
    './toolLabels': toolLabels,
    '@/lib/i18n': {
      translate: (text, params) => text.replace(/[{](\w+)[}]/g, (_, key) => params[key]),
    },
  })
  const render = (record, pending = false) =>
    renderToStaticMarkup(
      createElement(ChatToolRecord, {
        pending,
        record: { id: 'tool', name: 'search_icons', state: 'success', ...record },
      })
    )
  const pending = render({}, true)
  assert.match(pending, /搜索图标.*进行中/)
  assert.doesNotMatch(pending, /<details/)
  const success = render({ argsText: 'query', resultText: 'found' })
  assert.match(
    success,
    /<details[^>]*><summary.*搜索图标.*<\/summary>.*调用参数.*query.*执行结果.*found/
  )
  assert.doesNotMatch(success, /<details[^>]* open/)
  const page = render({
    name: 'icons_list',
    argsText: '{"cursor":60,"limit":100}',
    resultText: '{"ok":true,"count":99,"total":159,"nextCursor":null}',
  })
  assert.match(page, /第 61–159 项，共 159 项。模型收到每项的编号、名称/)
  const layout = render({
    name: 'get_layout',
    resultText: JSON.stringify({
      grid: {
        page: 2,
        height: 4,
        columns: 3,
        startRow: 3,
        rows: ['f1 f1 i120', '. . .'],
        labels: { f1: '办公' },
      },
    }),
  })
  assert.match(layout, /第 2 页 · 3 列 × 4 行/)
  assert.match(layout, /<pre[^>]*> 3 +f1 +f1 +i120\n 4 +\. +\. +\.<\/pre>/)
  assert.match(layout, /f1 办公/)
  const failure = render({ state: 'error', resultText: 'invalid input' })
  assert.match(failure, /失败.*invalid input/)
  assert.doesNotMatch(failure, /工具调用已完成/)
  const missing = render({ name: 'organize_icons', state: 'error' }, true)
  assert.match(
    missing,
    /<summary.*整理图标.*失败.*<\/summary>.*失败原因.*organize_icons.*这条记录未保存失败原因/
  )
  assert.doesNotMatch(missing, /进行中/)
  const rejected = render({
    name: 'organize_icons',
    state: 'error',
    argsText: 'group A',
    resultText: '{"ok":false,"error":"Duplicate icon"}',
  })
  assert.match(rejected, /<summary.*失败.*<\/summary>.*失败原因.*Duplicate icon.*调用参数.*group A/)
  assert.doesNotMatch(render({}), /<summary/)
})

test('AI group and folder artwork use the local thumbnail and recover from missing images', () => {
  let failed
  const { AiOrganizeSnapshotPreview } = renderModule('./AiOrganizeSnapshotPreview.tsx', {
    react: { useState: () => [failed, value => (failed = value)] },
    'lucide-react': { AppWindow: 'fallback', FolderClosed: 'folder' },
    '@/components/icon-grid/views/folderVisualPolicy': {
      scaledRadius: value => value,
      DESKTOP_FOLDER_SURFACE_CLASS: 'folder-icon-surface',
    },
  })
  const source = 'http://dgoicon.localhost/one/48'
  const tree = AiOrganizeSnapshotPreview({
    snapshot: { id: 'plan' },
    isActive: true,
    canEdit: false,
    groups: [{ id: 'group', folderSize: '1x1', folderName: 'Tools', iconKeys: ['one', 'two'] }],
    iconByKey: new Map([['one', { icon_base64: source }]]),
    resolveIconName: key => key,
  })
  const images = []
  let hasMaterial = false
  const collect = element => {
    if (Array.isArray(element)) return element.forEach(collect)
    if (!element?.props) return
    if (element.props.className?.includes('folder-icon-surface')) {
      hasMaterial = true
      assert.equal(element.props.children, undefined)
    }
    if (element.props.source === source) images.push(element)
    else if (typeof element.type === 'function') collect(element.type(element.props))
    else collect(element.props.children)
  }
  collect(tree)
  assert.ok(hasMaterial)
  assert.equal(images.length, 2)
  for (const { type: render, props } of images) {
    failed = undefined
    const image = render(props)
    assert.equal(image.props.src, source)
    image.props.onError()
    assert.equal(render(props).type, 'fallback')
    assert.equal(render({ ...props, source: `${source}?v=2` }).type, 'img')
  }
})

test('AI updates the launchpad without stealing focus during edits and applies only the visible draft', async () => {
  const calls = []
  const refs = []
  let cursor = 0
  let timer
  let applyPreview
  let dismissPreview
  let onFocus
  let notifyEdit
  let mirrored
  let launchpadId
  let closedKey = null
  let ready
  const keys = []
  let dismissed = 0
  let applied = 0
  let request = 0
  let cleanups = []
  const { useAiLaunchpadPreview } = renderModule(
    './useAiLaunchpadPreview.ts',
    {
      react: {
        useEffect: effect => cleanups.push(effect()),
        useEffectEvent: callback => callback,
        useState: initial =>
          initial === 0 ? [request, update => (request = update(request))] : [initial, () => {}],
        useRef: current => (refs[cursor++] ??= { current }),
      },
      '@tauri-apps/api/window': {
        getCurrentWindow: () => ({
          onFocusChanged: async callback => {
            onFocus = () => callback({ payload: true })
            return () => {}
          },
          listen: async (name, callback) => {
            if (name === 'desktopgo:launchpad-ready') ready = callback
            if (name === 'desktopgo:preview-edited') notifyEdit = payload => callback({ payload })
            if (name === 'desktopgo:apply-preview') applyPreview = id => callback({ payload: id })
            if (name === 'desktopgo:dismiss-preview') {
              dismissPreview = key => callback({ payload: key })
            }
            return () => {}
          },
        }),
      },
      '@tauri-apps/api/core': {
        invoke: async (command, args) => {
          if (args?.action === 'previewStatus') return { id: launchpadId, closedKey }
          calls.push(args?.action ?? command)
          if (args?.action === 'showPreview') {
            assert.equal(args.input.layout, mirrored)
            keys.push(args.input.previewKey)
            launchpadId = calls.length
          }
          return { id: calls.length }
        },
      },
      '../ui/toast': { useToast: () => ({ error: assert.fail }) },
    },
    {
      crypto: globalThis.crypto,
      window: {
        setTimeout: callback => (timer = callback),
        clearTimeout: () => (timer = null),
      },
    }
  )
  const render = (phase, name) => {
    cleanups.forEach(dispose => dispose?.())
    cleanups = []
    cursor = 0
    const draft = {
      version: 'original',
      groups: [{ folder_name: name }],
      websites: [],
      layout: mirrored,
      onSync: (layout, snapshotId) => {
        assert.equal(snapshotId, 'snapshot')
        mirrored = layout
      },
    }
    return useAiLaunchpadPreview(
      phase,
      'snapshot',
      draft,
      async pending => {
        assert.equal(await pending, launchpadId)
        applied++
      },
      () => dismissed++
    )
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  render('preview', 'Tools')
  await settle()
  assert.deepEqual(calls, ['showPreview', 'activate_main_window'])
  render('preview', 'Tool')
  const actions = render('preview', 'Utilities')
  timer()
  await settle()
  assert.deepEqual(calls, ['showPreview', 'activate_main_window', 'showPreview'])
  const manual = { slots: ['b', 'a'] }
  notifyEdit({ id: 3, layout: manual, revision: 2 })
  notifyEdit({ id: 3, layout: { slots: ['a', 'b'] }, revision: 1 })
  notifyEdit({ id: 1, layout: { slots: [] }, revision: 3 })
  assert.equal(mirrored, manual)
  render('preview', 'Utilities')
  assert.equal(timer, null, 'manual changes are not sent back as a new preview')
  applyPreview(1)
  await settle()
  assert.equal(applied, 0)
  actions.reveal()
  await settle()
  assert.deepEqual(calls, [
    'showPreview',
    'activate_main_window',
    'showPreview',
    'activate_main_window',
  ])
  assert.equal(keys[0], keys[1])
  applyPreview(3)
  applyPreview(3)
  await settle()
  assert.equal(applied, 1)
  render('idle', '')
  await settle()
  assert.equal(calls.at(-1), 'clearPreview')
  render('preview', 'Another plan')
  await settle()
  assert.notEqual(keys.at(-1), keys[0])
  dismissPreview(keys[0])
  assert.equal(dismissed, 0)
  await onFocus()
  assert.equal(dismissed, 0)
  dismissPreview(keys.at(-1))
  assert.equal(dismissed, 1)
  applyPreview(launchpadId)
  await settle()
  assert.equal(applied, 1)
  render('preview', 'Another plan')
  await settle()
  const openKey = keys.at(-1)
  launchpadId = null
  await ready()
  assert.equal(dismissed, 1)
  assert.equal(request, 1)
  render('preview', 'Another plan')
  timer()
  await settle()
  assert.equal(keys.at(-1), openKey)
  assert.equal(calls.at(-1), 'showPreview', 'restoration keeps focus on the current window')
  launchpadId = null
  closedKey = openKey
  await onFocus()
  assert.equal(dismissed, 2)
  render('preview', 'Pending')
  await settle()
  const edited = render('preview', 'Edited')
  edited.apply()
  await settle()
  assert.equal(applied, 2)
})

test('settings copies the displayed CLI prompt independently of an explicit installation', async () => {
  const calls = []
  let copied
  const state = []
  let cursor = 0
  let mounted = false
  const { CliInstallCard } = renderModule('../settings/CliInstallCard.tsx', {
    react: {
      useState: initial => {
        const index = cursor++
        if (state.length <= index) state.push(initial)
        return [state[index], value => (state[index] = value)]
      },
      useEffect: effect => {
        if (!mounted) effect()
        mounted = true
      },
    },
    '@tauri-apps/api/core': {
      invoke: async (command, { install }) => {
        calls.push([command, install])
        return { installed: install, current: install, path: 'bin/desktopgo-cli.exe' }
      },
    },
    'lucide-react': { Terminal: 'terminal', Copy: 'copy' },
    '../ui/useCopyText': { useCopyText: text => ({ copy: () => (copied = text) }) },
    '../ui/button': { Button: 'button' },
    '../ui/setting-components': { SettingCard: 'card' },
  })
  const card = () => {
    cursor = 0
    return CliInstallCard().props.children
  }
  const button = () => card()[0].props.children[1].props
  assert.ok(button().disabled)
  await new Promise(resolve => setImmediate(resolve))
  const [header, prompt] = card()[1].props.children
  header.props.children[1].props.onClick()
  assert.equal(copied, prompt.props.children)
  assert.equal(
    copied,
    '使用 DesktopGo CLI 整理启动台的图标，把启动台的图标按照分类整理成文件夹，把图标排版整理美化，不要移动dock栏的图标。'
  )
  assert.deepEqual(calls, [['cli_status', false]])
  assert.equal(button().children[1], '安装 CLI')
  await button().onClick()
  assert.deepEqual(calls[1], ['cli_status', true])
  assert.ok(button().disabled)
  assert.equal(button().children[1], 'CLI 已安装')
})
