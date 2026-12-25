import test from 'node:test'
import assert from 'node:assert/strict'
import { renderModule } from './renderAiTestModule.js'
import * as sessions from '../../lib/aiOrganizeSessions.ts'
import * as sessionRun from './aiSessionRun.ts'

const settle = () => new Promise(setImmediate)
const old = {
  ...sessions.createAiOrganizeSession('prior chat'),
  messages: [
    { id: 'original', role: 'user', content: 'before', status: 'success', createdAt: 123 },
  ],
}
// Drive the actual panel, execution hook and queue. Only React scheduling, IPC,
// the model and unrelated child controls are substituted; effects honor cleanup.
function panel({ ready, load, english = false }) {
  const slots = [],
    events = [],
    writes = []
  let i = 0,
    effects = []
  const react = {
    forwardRef: fn => fn,
    useImperativeHandle() {},
    useRef(value) {
      return (slots[i++] ??= { current: value })
    },
    useState(initial) {
      const slot = (slots[i++] ??= { value: typeof initial === 'function' ? initial() : initial })
      return [
        slot.value,
        next => {
          slot.value = typeof next === 'function' ? next(slot.value) : next
        },
      ]
    },
    useMemo(fn, deps) {
      const slot = (slots[i++] ??= {})
      if (!slot.deps || deps.some((value, index) => value !== slot.deps[index])) {
        slot.value = fn()
        slot.deps = deps
      }
      return slot.value
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps)
    },
    useEffect(fn, deps) {
      const slot = (slots[i++] ??= {})
      if (!slot.deps || deps.some((v, index) => v !== slot.deps[index]))
        effects.push(() => {
          slot.off?.()
          slot.off = fn()
          slot.deps = deps
        })
    },
  }
  const store = {
    ...sessions,
    createAiOrganizeSession(...args) {
      events.push('create')
      return sessions.createAiOrganizeSession(...args)
    },
    async loadAiOrganizeSessions() {
      events.push('load')
      return load()
    },
    async saveAiOrganizeSessions(list) {
      events.push('save')
      writes.push(structuredClone(list))
    },
  }
  const startup = renderModule('./useAiSessionStartup.ts', {
    react,
    '../../lib/aiOrganizeSessions': store,
    '../settings/aiUsage/ready': {
      usageAccess: {
        ready() {
          events.push('ready')
          return ready()
        },
      },
    },
  })
  const execution = renderModule(
    './useAiOrganizeExecution.ts',
    {
      react,
      '@/lib/aiOrganizeSessions': store,
      '@/lib/aiConfigStore': { loadAiConfig: async () => ({}), isAiConfigReady: () => true },
      './aiSessionRun': sessionRun,
      './aiReplyStream': {
        emptyReply: () => ({ parts: [] }),
        createAiReplyStream: () => ({
          reset() {},
          finish: () => ({ parts: [] }),
          answer: () => '',
        }),
      },
      './piRuntime': { listenPi: () => () => {} },
    },
    { AbortController }
  )
  const chat = {
    accepts: () => true,
    get: () => ({ selection: {} }),
    async clear(id, message, current) {
      assert.ok(current())
      events.push('clear:' + id)
      return true
    },
    error(e) {
      throw e
    },
  }
  const noop = () => {},
    empty = () => ({})
  const { AiOrganizePanel } = renderModule('./AiOrganizePanel.tsx', {
    react,
    'framer-motion': { useReducedMotion: () => false },
    'lucide-react': { Bot: 'bot' },
    '../ui/WindowTitlebar': { WindowTitlebar: 'header' },
    '@/components/ui/native-scroll-area': { NativeScrollArea: 'scroll' },
    '@/lib/i18n': { translate: s => s, useI18n: () => ({ language: english ? 'en' : 'zh' }) },
    './conversation/Assistant': { Assistant: 'assistant' },
    './conversation/useConversation': { useConversation: () => chat },
    './conversation/messages': { textFor: () => s => s },
    './conversation/run': {
      runner: () => async () => {
        events.push('model')
        return { content: 'done' }
      },
    },
    '@/components/ui/toast': { useToast: () => ({ info: noop }) },
    '../../lib/search/useShortcutUsage': { useShortcutUsage: empty },
    './smartLayout': { frequentShortcuts: () => [] },
    '@/lib/aiOrganizeSessions': store,
    './AiOrganizeComposer': { AiOrganizeComposer: 'composer' },
    './AiOrganizePanelHeaderActions': { AiOrganizePanelHeaderActions: 'actions' },
    './AiOrganizeHistoryMenu': { AiOrganizeHistoryMenu: 'history' },
    './AiScrollToBottomButton': { AiScrollToBottomButton: 'bottom' },
    './useTranscriptScroll': { useTranscriptScroll: () => ({ scrollToBottom: noop }) },
    './AiTurnRail': { AiTurnRail: 'rail' },
    './AiOrganizeSuggestions': { AiOrganizeSuggestions: 'suggestions' },
    './aiOrganizePanelModel': { toAiGroups: () => [], getEditPrompt: () => '' },
    './useAiOrganizeExecution': execution,
    './useAiSessionStartup': startup,
    './useAiOrganizeConfig': { useAiOrganizeConfig: empty },
    './useAiOrganizeMenuDismiss': { useAiOrganizeMenuDismiss: noop },
    './useQueuedPrompts': renderModule('./useQueuedPrompts.ts', { react }),
    './useAiOrganizeRunState': { useAiOrganizeRunState: noop },
    './useAiIconNameResolver': { useAiIconNameResolver: empty },
    './useAiLaunchpadPreview': { useAiLaunchpadPreview: empty },
    '@/components/chat/ChatMessage': { ChatMessageUser: 'user', ChatMessageAssistant: 'reply' },
    '@/components/chat/ChatAgentTrace': { ChatAgentTrace: 'trace' },
    './AiMessageActions': { AiMessageActions: 'message-actions' },
  })
  function render(open = true) {
    i = 0
    effects = []
    const root = AiOrganizePanel({ frame: {}, icons: [], customNames: {}, open }, null)
    effects.forEach(fn => fn())
    const nodes = []
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit)
      else if (node?.props) {
        nodes.push(node)
        visit(node.props.children)
      }
    }
    visit(root)
    const get = type => nodes.find(n => n.type === type)?.props
    return {
      composer: get('composer'),
      actions: get('actions'),
      history: get('history'),
      retry: get('button'),
      alert: nodes.find(n => n.props.role === 'alert')?.props.children[0],
    }
  }
  return { render, events, writes }
}
async function blocked(ui) {
  assert.equal(ui.actions.isBusy, true)
  assert.equal(ui.composer.sessionsLoaded, false)
  ui.actions.onNewSession()
  ui.composer.onSendPrompt('blocked')
  await ui.history.onDeleteSession(old.id)
}
test('First submission waits for import and the subsequent load; empty history creates only after both succeed', async () => {
  const imported = Promise.withResolvers(),
    loaded = Promise.withResolvers()
  const f = panel({ ready: () => imported.promise, load: () => loaded.promise })
  await blocked(f.render())
  assert.deepEqual(f.events, ['ready'])
  imported.resolve(true)
  await settle()
  await blocked(f.render())
  assert.deepEqual(f.events, ['ready', 'load'])
  loaded.resolve([])
  await settle()
  const ui = f.render()
  assert.equal(ui.composer.sessionsLoaded, true)
  assert.deepEqual(f.events, ['ready', 'load', 'create'])
  ui.composer.onSendPrompt('hello')
  await settle()
  assert.deepEqual(f.events, ['ready', 'load', 'create', 'save', 'model', 'save'])
  assert.equal(f.writes[0][0].messages.at(-1).status, 'running')
  assert.equal(f.writes[1][0].messages.at(-1).status, 'success')
})
test('Import denial prevents history mutation, retry restores the original conversation before first deletion', async () => {
  let allow = false
  const f = panel({ ready: async () => allow, load: async () => [old] })
  f.render()
  await settle()
  const denied = f.render()
  assert.match(denied.alert, /用量历史导入失败/)
  assert.equal(denied.retry.children, '重试')
  await blocked(denied)
  assert.deepEqual(f.events, ['ready'])
  allow = true
  denied.retry.onClick()
  await blocked(f.render())
  await settle()
  const restored = f.render()
  assert.equal(restored.composer.session.id, old.id)
  assert.equal(restored.alert, undefined)
  await restored.history.onDeleteSession(old.id)
  assert.deepEqual(f.events, ['ready', 'ready', 'load', `clear:${old.id}`, 'save'])
  assert.equal(f.writes[0].length, 0)
})
test('An already imported ledger does not turn rejected or corrupt history into empty history; retry preserves old messages', async () => {
  let broken = true
  const f = panel({
    ready: async () => true,
    load: async () => {
      if (broken) throw Error('PRIVATE JSON')
      return [old]
    },
    english: true,
  })
  f.render()
  await settle()
  const failed = f.render()
  assert.match(failed.alert, /Chat history could not be loaded/)
  assert.doesNotMatch(failed.alert, /PRIVATE/)
  assert.equal(failed.retry.children, 'Retry')
  await blocked(failed)
  assert.deepEqual(f.events, ['ready', 'load'])
  broken = false
  failed.retry.onClick()
  f.render()
  await settle()
  const restored = f.render()
  restored.composer.onSendPrompt('continue')
  await settle()
  assert.equal(f.writes[0][0].messages[0].content, 'before')
  assert.equal(f.writes[0][0].id, old.id)
})
test('A closed or replaced panel invalidates pending loads and previously captured send/delete callbacks', async () => {
  const slow = Promise.withResolvers()
  let first = true
  const f = panel({ ready: async () => true, load: async () => (first ? slow.promise : [old]) })
  f.render()
  await settle()
  f.render(false)
  first = false
  f.render()
  await settle()
  const restored = f.render()
  slow.resolve([])
  await settle()
  assert.equal(f.render().composer.session.id, old.id)
  f.render(false)
  restored.actions.onNewSession()
  restored.composer.onSendPrompt('stale')
  await restored.history.onDeleteSession(old.id)
  await settle()
  assert.deepEqual(f.events, ['ready', 'load', 'ready', 'load'])
})
