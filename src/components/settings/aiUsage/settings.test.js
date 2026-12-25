import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { F4 } from '../../ai/contracts/tests/fixtures.ts'
import { sessionUsage } from '../../ai/agentContext.ts'
import { createWebSettings } from '../../ai/web/settings.ts'
import { usagePort, usageRange, usageSessionRef } from '../../../lib/aiUsage/index.ts'
import { findSettingsSearchResults } from '../settingsSearchCatalog.ts'
import { locateSetting } from '../settingsSearchLocation.ts'
import { aiTabTarget, navigationTarget, openUsageSettings } from './navigation.ts'
import { openSettingsEntry, listenSettingsEntry } from './context.ts'
import * as messages from './messages.ts'
import * as format from './format.ts'
import * as ready from './ready.ts'
import { createMeter } from '../../ai/runtime/events.ts'
import { loadAiOrganizeSessions, loadUsageHistory } from '../../../lib/aiOrganizeSessions.ts'

let access
const storage = ['desktopgo', 'ai', 'usage', 'v1'].join('.')
const history = JSON.stringify({
  sessions: [
    {
      id: 'old-session',
      messages: [
        {
          id: 'turn',
          role: 'assistant',
          content: 'fixture only',
          createdAt: Date.now(),
          usage: { model: 'legacy', requests: 1, inputTokens: 4, outputTokens: 3, totalTokens: 7 },
        },
      ],
    },
  ],
})

const require = createRequire(import.meta.url)
const zh = messages.settingsText(false),
  en = messages.settingsText(true)
function load(path, modules = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
    },
  })
  const exports = {}
  const imports = {
    './messages': messages,
    '../aiUsage/messages': messages,
    './format': format,
    './ready': { usageAccess: access },
    '../aiUsage/ready': {
      ...ready,
      withConnectionUsage: (run, t, toast) => ready.withConnectionUsage(run, t, toast, access),
    },
    '../../ui/toast': { useToast: () => ({ info: assert.fail, error: assert.fail }) },
    '../../../lib/aiUsage': { usagePort, usageRange },
    ...modules,
  }
  new Function('exports', 'require', outputText)(exports, key => imports[key] ?? require(key))
  return exports
}
const { Report } = load('./Report.tsx')
const markup = (report, t = zh) => renderToStaticMarkup(createElement(Report, { report, t }))

// Stateful JSX event harness: run the real callbacks, explicitly rerender after each action.
function harness(path, name, props, modules = {}) {
  const slots = []
  const cleanups = []
  let index = 0
  function memo(build, deps) {
    const i = index++
    if (!slots[i] || deps.some((v, j) => v !== slots[i].deps[j]))
      slots[i] = { value: build(), deps }
    return slots[i].value
  }
  const react = {
    useState(init) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      return [
        slots[i],
        v => {
          slots[i] = typeof v === 'function' ? v(slots[i]) : v
        },
      ]
    },
    useMemo: memo,
    useRef: value => memo(() => ({ current: value }), []),
    useEffect(fn, deps) {
      const i = index
      memo(() => {
        cleanups[i]?.()
        cleanups[i] = fn()
      }, deps)
    },
  }
  const Component = load(path, { ...modules, react })[name]
  function nodes() {
    index = 0
    function walk(node) {
      return node?.props ? [node, ...[node.props.children].flat(Infinity).flatMap(walk)] : []
    }
    return walk(Component(props))
  }
  return {
    nodes,
    dispose: () => cleanups.forEach(fn => fn?.()),
    button: text => nodes().find(n => n.type === 'button' && n.props.children === text)?.props,
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve))
function local(t, readHistory = () => null, initialLedger = null) {
  access = ready.createUsageAccess()
  let chain = Promise.resolve()
  let ledger = initialLedger
  const calls = []
  globalThis.window = { crypto }
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_, fn) => {
        const run = chain.then(fn)
        chain = run.catch(() => {})
        return run
      },
    },
  })
  mockIPC((cmd, args) => {
    calls.push([cmd, args])
    switch (cmd) {
      case 'get_layout_payload':
        return args.key === storage ? ledger : readHistory()
      case 'set_layout_payload':
        assert.equal(args.key, storage)
        assert.equal(args.expectedRevision, JSON.parse(ledger)?.revision ?? 0)
        ledger = args.payload
        return
      case 'create_settings_window':
      case 'activate_settings_window':
        return
      default:
        assert.fail(cmd)
    }
  })
  t.after(() => {
    clearMocks()
    delete globalThis.window
    if (original) Object.defineProperty(navigator, 'locks', original)
    else delete navigator.locks
  })
  return calls
}
async function seed() {
  for (const e of [...F4.events, ...F4.extra]) assert.ok((await usagePort.record(e)).ok)
}

test('P0-20: search, cold/warm navigation and anonymized all-time session filter', async t => {
  const calls = local(t)
  for (const q of ['用量', 'Token', '费用', '请求次数', 'usage'])
    assert.equal(findSettingsSearchResults(q, 'zh')[0].setting.id, 'ai-usage')
  assert.equal(findSettingsSearchResults('联网辅助分类', 'zh')[0].setting.id, 'ai-web')
  await openUsageSettings('anon1')
  assert.deepEqual(
    calls.map(c => c[0]),
    ['create_settings_window', 'activate_settings_window']
  )
  const { tab } = calls[0][1]
  assert.ok(!tab.includes('anon1'))
  const sessionRef = await usageSessionRef('anon1')
  const target = aiTabTarget(tab)
  assert.deepEqual(target.filter, { sessionRef })
  assert.deepEqual(navigationTarget({ page: 'usage', filter: { sessionRef } }), target)
  assert.equal(navigationTarget({ page: 'usage', filter: { sessionRef: 'anon1' } }), null)
  assert.equal(navigationTarget({ page: 'setting', key: 'iconSize' }).setting.id, 'icon-size')
  await seed()
  calls.length = 0
  const view = harness(
    './UsageView.tsx',
    'UsageView',
    { initial: target.filter, t: zh },
    { './Report': { Report }, './Controls': { Budget: 'budget', ClearUsage: 'clear' } }
  )
  const report = () => view.nodes().find(n => n.type === Report)?.props.report
  const selects = () =>
    view
      .nodes()
      .filter(n => n.type === 'select')
      .map(n => n.props)
  assert.equal(selects()[0].value, 'all')
  await settle()
  const totals = sessionUsage({
    archivedMessages: [{ role: 'assistant', usage: F4.expected }],
    messages: [
      { role: 'assistant', usage: { ...F4.extra[0].reported, requests: 1, totalTokens: 5 } },
    ],
  })
  for (const field of [
    'totalTokens',
    'inputTokens',
    'outputTokens',
    'cachedTokens',
    'cacheWriteTokens',
    'requests',
  ])
    assert.equal(report().totals[field], totals[field])
  selects()[4].onChange({ target: { value: '' } })
  view.nodes()
  await settle()
  assert.equal(report().totals.sessions, 2)
  assert.equal(report().groups.filter(g => g.by === 'day').length, 2)
  assert.equal(report().groups.filter(g => g.by === 'model').length, 2)
  assert.match(markup(report()), /上报不完整的请求: 2/)
  assert.match(markup(report(), en), /Model: Unknown/)
  selects()[2].onChange({ target: { value: 'm1' } })
  selects()[0].onChange({ target: { value: 'custom' } })
  view
    .nodes()
    .filter(n => n.type === 'input')
    .forEach(n => n.props.onChange({ target: { value: '2026-01-01' } }))
  view.nodes()
  await settle()
  assert.deepEqual(report().totals, F4.expected)
  assert.deepEqual(report().details[0].totals, F4.expected)
  assert.deepEqual(report().groups.find(g => g.by === 'day').totals, F4.expected)
  assert.ok(calls.every(([cmd]) => cmd === 'get_layout_payload'))
  view.dispose()
})

test('default seven days, empty, no match, failure and independent currency coverage', async t => {
  local(t)
  const view = harness(
    './UsageView.tsx',
    'UsageView',
    { t: en },
    { './Report': { Report }, './Controls': { Budget: 'budget', ClearUsage: 'clear' } }
  )
  assert.equal(view.nodes().find(n => n.type === 'select').props.value, '7d')
  await settle()
  view.dispose()
  assert.match(markup((await usagePort.load()).value), /暂无用量/)
  assert.match(markup(null), /加载失败/)
  await seed()
  assert.match(markup((await usagePort.load({ model: 'none' })).value), /没有符合/)
  const data = (await usagePort.load({})).value
  data.totals.costs = ['USD', 'EUR'].map(currency => ({
    kind: 'model',
    currency,
    source: 'fixture',
    estimate: 0.2,
    total: 2,
    covered: 1,
  }))
  const html = markup(data, en)
  assert.match(html, /USD 0.2/)
  assert.match(html, /EUR 0.2/)
  assert.match(html, /Requests priced 1\/2/)
  assert.doesNotMatch(html, /USD 0.4/)
})

test('USG-06 cancel and unmount invalidate approval; explicit range clear retains other dates', async t => {
  local(t)
  await seed()
  let refreshed = 0
  const ui = harness('./Controls.tsx', 'ClearUsage', {
    range: F4.clearReplay.range,
    t: zh,
    refresh: () => refreshed++,
  })
  await ui.button('清除全部统计').onClick()
  const stale = ui.button('确认清除').onClick
  ui.button('取消').onClick()
  await stale()
  assert.equal((await usagePort.load({})).value.totals.requests, 4)
  await ui.button('清除所选日期的统计').onClick()
  await ui.button('确认清除').onClick()
  assert.equal(refreshed, 1)
  assert.equal((await usagePort.load({})).value.totals.requests, 1)
  await ui.button('清除全部统计').onClick()
  const confirm = ui.button('确认清除').onClick
  ui.dispose()
  await confirm()
  assert.equal((await usagePort.load({})).value.totals.requests, 1)
})

test('WEB-01/06: opening, switching, clearing cache and cancelling never search; explicit fixed test only', async t => {
  let reads = 0
  local(t, () => {
    reads++
    if (reads === 1) throw Error('history unavailable')
    return history
  })
  const data = new Map(),
    searches = []
  let verified = false
  const web = createWebSettings(
    {
      getItem: k => data.get(k),
      setItem: (k, v) => data.set(k, v),
      removeItem: k => data.delete(k),
    },
    {
      status: async () => ({ verified, keyConfigured: true }),
      search: async name => {
        searches.push(name)
        return { sent: true, error: null, hits: [] }
      },
    }
  )
  const ui = harness(
    '../aiWeb/WebSettingsView.tsx',
    'WebSettingsView',
    { t: zh },
    { '../../ai/web/settings': { createWebSettings: () => web } }
  )
  ui.nodes()
  await settle()
  assert.equal(web.config().mode, 'off')
  const mode = async value => {
    ui.nodes()
      .find(n => n.type === 'select')
      .props.onChange({ target: { value } })
    await settle()
  }
  await mode('ask')
  assert.ok(ui.button('测试连接').disabled)
  verified = true
  await mode('public-auto')
  assert.equal(ui.button('测试连接').disabled, false)
  ui.button('测试连接').onClick()
  ui.button('取消').onClick()
  ui.button('清除检索缓存').onClick()
  ui.button('确认清除').onClick()
  await settle()
  assert.equal(reads, 0)
  assert.deepEqual(searches, [])
  ui.button('测试连接').onClick()
  await ui.button('确认发送').onClick()
  assert.equal(reads, 1)
  assert.deepEqual(searches, [])
  assert.equal((await usagePort.load({})).value.hasRecords, false)
  ui.button('测试连接').onClick()
  await ui.button('确认发送').onClick()
  const stored = (await usagePort.load({})).value
  assert.equal(stored.totals.totalTokens, 7)
  assert.equal(stored.totals.searches, 1)
  assert.equal(stored.details.filter(d => d.taskType === 'connection-test').length, 1)
  assert.equal(reads, 2)
  await mode('off')
  assert.ok(ui.button('测试连接').disabled)
  assert.deepEqual(searches, ['DBeaver'])
  ui.dispose()
})

test('first report waits for a single history import across simultaneous views and clear never resurrects it', async t => {
  let reads = 0
  const calls = local(t, () => {
    reads++
    return history
  })
  const render = () =>
    harness(
      './UsageView.tsx',
      'UsageView',
      { t: zh },
      { './Report': { Report }, './Controls': { Budget: 'budget', ClearUsage: 'clear' } }
    )
  const a = render(),
    b = render()
  a.nodes()
  b.nodes()
  assert.ok(await access.ready())
  await settle()
  for (const view of [a, b]) {
    const report = view.nodes().find(n => n.type === Report).props.report
    assert.equal(report.totals.totalTokens, 7)
    assert.match(markup(report), /含历史汇总/)
    assert.doesNotMatch(markup(report), /fixture only|old-session/)
    view.dispose()
  }
  assert.equal(reads, 1)
  assert.equal(calls.filter(([cmd]) => cmd === 'set_layout_payload').length, 1)
  const clear = harness('./Controls.tsx', 'ClearUsage', { range: {}, t: zh, refresh() {} })
  await clear.button('清除全部统计').onClick()
  await clear.button('确认清除').onClick()
  clear.dispose()
  const reopened = ready.createUsageAccess()
  assert.equal((await reopened.load({})).value.hasRecords, false)
  assert.equal(reads, 1)
})

test('failed migration preserves ledger and blocks first model send and clear until retry', async t => {
  let reads = 0
  local(t, () => {
    reads++
    if (reads <= 2) throw Error('unavailable')
    return history
  })
  await usagePort.setBudget({ tokens: 10 })
  const clear = harness('./Controls.tsx', 'ClearUsage', { range: {}, t: zh, refresh: assert.fail })
  await clear.button('清除全部统计').onClick()
  assert.equal(clear.button('确认清除'), undefined)
  clear.dispose()
  const alerts = []
  const feedback = { info: m => alerts.push(m), error: assert.fail }
  let sends = 0
  const run = async options => {
    assert.ok(options.test)
    assert.equal(options.taskType, 'connection')
    assert.equal((await usagePort.load({})).value.hasHistory, true)
    sends++
    const meter = createMeter(
      options,
      options.requestId,
      options.requestId,
      'fixture',
      'test-model'
    )
    meter.sent('synthetic')({
      inputTokens: 3,
      outputTokens: 1,
      cachedTokens: 0,
      cacheWriteTokens: 0,
    })
    await meter.finish('failed')
    throw Error('synthetic model failure')
  }
  const testModel = () => ready.testModelConnection(run, 'test-1', {}, zh, feedback, access)
  await assert.rejects(testModel(), ready.UsageInitializationError)
  assert.equal(sends, 0)
  assert.deepEqual((await usagePort.getBudget()).value, { tokens: 10 })
  await assert.rejects(testModel(), /synthetic model failure/)
  assert.equal(sends, 1)
  assert.equal(reads, 3)
  assert.equal(alerts.length, 1)
  assert.match(alerts[0], /11 \/ 10 Token/)
  assert.deepEqual((await usagePort.takeReminders()).value, [])
  const data = (await access.load({ taskType: 'connection' })).value
  assert.equal(data.totals.requests, 1)
  assert.equal(data.totals.totalTokens, 4)
  assert.equal(data.details[0].status, 'failed')
  assert.equal((await access.load({})).value.totals.totalTokens, 11)
})

test('settings search reveals an AI page, focuses its first enabled control and removes highlighting', t => {
  local(t)
  Object.assign(window, { clearTimeout, setTimeout })
  globalThis.MutationObserver = class {
    disconnect() {}
  }
  t.after(() => {
    delete globalThis.MutationObserver
  })
  for (const query of ['费用', '联网']) {
    const { setting } = findSettingsSearchResults(query, 'zh')[0]
    const active = new Set()
    let focused = false
    const control = {
      matches: selector => selector.includes('button'),
      getClientRects: () => [{}],
      focus: () => {
        focused = true
      },
    }
    const target = {
      matches: () => false,
      querySelectorAll: () => [control],
      classList: { add: key => active.add(key), remove: key => active.delete(key) },
    }
    const container = {
      scrollTop: 120,
      querySelector: selector => (selector === `[data-setting-id="${setting.id}"]` ? target : null),
    }
    const release = locateSetting(container, setting.id)
    assert.ok(focused)
    assert.equal(container.scrollTop, 0)
    assert.ok(active.has('settings-search-highlight'))
    release()
    assert.equal(active.size, 0)
  }
})

test('monthly reminders are optional, persist locally and only notify', async t => {
  local(t)
  const now = Date.now()
  assert.ok((await usagePort.record({ ...F4.events[1], startedAt: now, occurredAt: now })).ok)
  const ui = harness('./Controls.tsx', 'Budget', { t: zh })
  ui.nodes()
  await settle()
  const inputs = () =>
    ui
      .nodes()
      .filter(n => n.type === 'input')
      .map(n => n.props)
  const save = async () => {
    ui.nodes()
      .find(n => n.type === 'form')
      .props.onSubmit({ preventDefault() {} })
    await settle()
  }
  inputs()[0].onChange({ target: { value: '500' } })
  await save()
  assert.equal((await usagePort.getBudget()).value.tokens, 500)
  assert.match(ui.nodes().find(n => n.props.role === 'status').props.children, /已达到月度提醒阈值/)
  inputs()[0].onChange({ target: { value: '' } })
  await save()
  assert.deepEqual((await usagePort.getBudget()).value, {})
  assert.equal((await usagePort.load({})).value.totals.requests, 1)
  ui.dispose()
})

test('known zero, partially known zero and missing are consistent in each group, detail and total', async t => {
  local(t)
  await access.ready()
  const zero = {
    ...F4.events[1],
    reported: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    missing: ['cacheWriteTokens'],
  }
  assert.ok((await usagePort.record(zero)).ok)
  const first = (await access.load({})).value
  for (const item of [first, ...first.groups, ...first.details]) {
    assert.equal(item.missing.cacheWriteTokens, 1)
    assert.equal(item.coverage.cacheWriteTokens, 'unknown')
    assert.equal(item.coverage.totalTokens, 'known')
    assert.equal(item.coverage.cachedTokens, 'known')
  }
  const html = markup(first, en)
  const count = 1 + first.groups.length + first.details.length
  const values = (text, label) =>
    [...text.matchAll(new RegExp(`>${label}</dt><dd[^>]*>([^<]*)</dd>`, 'g'))].map(m => m[1])
  for (const label of ['Total tokens', 'Input', 'Output', 'Model cache read'])
    assert.deepEqual(values(html, label), Array(count).fill('0'))
  assert.deepEqual(values(html, 'Model cache write'), Array(count).fill('Unknown'))
  assert.equal(html.split(' · 0 Token · ').length - 1, count - 1)
  const blank = {
    ...F4.extra[1],
    sessionRef: zero.sessionRef,
    model: zero.model,
    taskId: zero.taskId,
  }
  assert.ok((await usagePort.record(blank)).ok)
  const partial = markup((await access.load({})).value, en)
  assert.deepEqual(values(partial, 'Input'), Array(count).fill('0*'))
  assert.deepEqual(values(partial, 'Total tokens'), Array(count).fill('0*'))
  assert.deepEqual(values(partial, 'Model cache write'), Array(count).fill('Unknown'))
})

test('P0-23: damaged history never closes migration; corrected payload retries through the same access', async t => {
  let raw
  const calls = local(t, () => raw)
  const turn = {
    id: 'm1',
    role: 'assistant',
    content: 'synthetic',
    usage: { model: 'demo', inputTokens: 12, outputTokens: 15, requests: 1 },
  }
  const payload = message => JSON.stringify({ sessions: [{ id: 's1', messages: [message] }] })
  for (raw of [
    '{"sessions":[',
    '{}',
    'null',
    '',
    '[]',
    '{"sessions":{}}',
    '{"sessions":[null]}',
    '{"sessions":[{"id":"s1","messages":{}}]}',
    payload({ ...turn, usage: 'broken' }),
    payload({ ...turn, usage: { inputTokens: -1 } }),
  ]) {
    await assert.rejects(loadAiOrganizeSessions(), { message: 'Invalid session history' })
    assert.equal(await access.ready(), false)
    assert.equal((await access.load({})).ok, false)
    await assert.rejects(
      ready.withConnectionUsage(assert.fail, zh, { info: assert.fail, error: assert.fail }, access),
      ready.UsageInitializationError
    )
  }
  assert.ok(calls.every(([cmd]) => cmd === 'get_layout_payload'))
  raw = '{}'
  await assert.rejects(loadAiOrganizeSessions(), { message: 'Invalid session history' })
  raw = payload(turn)
  assert.equal(await access.ready(), true)
  const all = (await access.load({})).value
  assert.equal(all.totals.totalTokens, 27)
  assert.equal(all.coverage.totalTokens, 'known')
  assert.equal(all.coverage.cachedTokens, 'unknown')
  assert.equal(all.totals.requests, 1)
  assert.equal(all.unknownDate, true)
  assert.equal(all.firstKnownAt, null)
  assert.equal(all.details[0].startedAt, 0)
  assert.equal((await access.load(usageRange('today'))).value.totals.sessions, 0)
  assert.match(markup(all, en), /27 Token/)
  assert.match(markup(all, en), /Undated records/)
  assert.equal(calls.filter(([cmd]) => cmd === 'set_layout_payload').length, 1)
  assert.equal((await loadAiOrganizeSessions())[0].messages[0].content, 'synthetic')
})

test('P0-22: strict migration preserves true zero, partial inputs, missing model, explicit total and unknown counts', async t => {
  const message = (id, usage) => ({
    id,
    role: 'assistant',
    content: 'private-body',
    createdAt: 'bad-date',
    usage,
  })
  const messages = [
    message('zero', {
      model: 'known',
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      requests: 1,
    }),
    message('partial', { model: 'partial', inputTokens: 0, requests: 1 }),
    message('missing', { model: 'unknown-counts', requests: 1 }),
    message('output', { outputTokens: 15, requests: 1 }),
    message('total', { model: 'explicit', totalTokens: 0, requests: 1 }),
    message('legacy', { model: 'no-requests', totalTokens: 12 }),
  ]
  local(t, () => JSON.stringify({ sessions: [{ id: 'legacy', messages }] }))
  const all = (await access.load({})).value
  assert.equal(all.totals.requests, 5)
  assert.equal(all.totals.totalTokens, 27)
  assert.equal(all.coverage.totalTokens, 'partial')
  assert.equal(all.groups.find(g => g.by === 'model' && g.key === null).totals.outputTokens, 15)
  for (const [model, display] of [
    ['known', '0'],
    ['partial', '0*'],
    ['unknown-counts', 'Unknown'],
    ['explicit', '0'],
    ['no-requests', '12'],
  ]) {
    const result = (await access.load({ model })).value
    const html = markup(result, en)
    assert.ok(html.includes(` · ${display} Token · `), model)
    assert.ok(html.includes(`>${display}</dd>`), model)
  }
  const zero = (await access.load({ model: 'known' })).value
  assert.equal(zero.coverage.cachedTokens, 'known')
  assert.equal(zero.coverage.cacheWriteTokens, 'unknown')
})

test('P0-23: legacy archive residual, duplicate turns, private fields, clear and restart', async t => {
  const turn = {
    id: 'private-id',
    role: 'assistant',
    content: 'private-body',
    usage: {
      model: 'C:\\private-path',
      inputTokens: 2,
      outputTokens: 5,
      requests: 1,
      apiKey: 'private-key',
    },
  }
  const session = {
    id: 'private-session',
    title: 'private-title',
    archivedTokens: 10,
    archivedMessages: [turn, turn],
    messages: [
      turn,
      {
        ...turn,
        id: 'new-message',
        usage: { model: 'sk-private-key', totalTokens: 2, requests: 1 },
      },
    ],
  }
  const raw = JSON.stringify({
    sessions: [
      session,
      session,
      {
        id: 'old',
        earlierTurns: [
          { role: 'user', content: 'private-user' },
          { role: 'assistant', content: 'private-body' },
        ],
        archivedTokens: 11,
      },
    ],
  })
  const calls = local(t, () => raw)
  const projected = JSON.stringify(await loadUsageHistory())
  assert.doesNotMatch(projected, /private-body|private-title|private-user|apiKey/)
  const report = (await access.load({})).value
  assert.equal(report.totals.totalTokens, 23)
  assert.equal(report.totals.requests, 2)
  assert.equal(report.unknownDate, true)
  const writes = () => calls.filter(([cmd]) => cmd === 'set_layout_payload')
  assert.equal(writes().length, 1)
  assert.doesNotMatch(writes()[0][1].payload, /private|new-message|earlierTurns|apiKey|content/)
  const approval = await usagePort.prepareClear({})
  assert.ok((await usagePort.clear({}, approval.value.approvalRef)).ok)
  const reopened = ready.createUsageAccess()
  assert.equal((await reopened.load({})).value.hasRecords, false)
  assert.equal(writes().length, 2)
  assert.ok(writes().every(([, args]) => args.key === storage))
})

test('absent storage and empty sessions are valid', async t => {
  let raw = null
  const calls = local(t, () => raw)
  for (raw of [null, '{"sessions":[]}', '{"sessions":[{"id":"empty","messages":[]}]}'])
    assert.deepEqual(await loadUsageHistory(), [])
  assert.ok(await access.ready())
  assert.equal((await access.load({})).value.hasRecords, false)
  assert.equal(calls.filter(([cmd]) => cmd === 'set_layout_payload').length, 1)
})

test('chat loader independently rejects damaged data after usage initialization, reads once and never writes', async t => {
  let raw = null
  const calls = local(t, () => {
    if (raw === 'ipc') throw Error('private-path')
    return raw
  })
  assert.ok(await access.ready())
  calls.length = 0
  for (raw of [
    'ipc',
    '',
    '{"sessions":["private-prompt"',
    'null',
    '{}',
    '[]',
    '{"sessions":1}',
    '{"sessions":[{}]}',
    '{"sessions":[{"messages":[null]}]}',
    '{"sessions":[{"messages":[{"role":"user","content":12}]}]}',
    '{"sessions":[{"messages":[{"role":"other","content":"private-prompt"}]}]}',
  ]) {
    const before = calls.length
    await assert.rejects(loadAiOrganizeSessions(), { message: 'Invalid session history' })
    assert.equal(calls.length, before + 1)
  }
  for (raw of [
    null,
    '{"sessions":[]}',
    '{"sessions":[{"id":"draft","messages":[],"snapshots":[]}]}',
  ]) {
    const before = calls.length
    assert.deepEqual(await loadAiOrganizeSessions(), [])
    assert.equal(calls.length, before + 1)
  }
  raw = JSON.stringify({
    sessions: [
      {
        id: 'old',
        earlierTurns: [
          { role: 'user', content: 'legacy question' },
          { role: 'assistant', content: 'legacy answer' },
        ],
        messages: [{ role: 'user', content: 'new' }],
        archivedTokens: 5,
      },
      { id: 'draft', messages: [], snapshots: [] },
    ],
  })
  const before = calls.length
  const sessions = await loadAiOrganizeSessions()
  assert.equal(calls.length, before + 1)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].archivedMessages[1].content, 'legacy answer')
  assert.equal(sessions[0].messages[0].content, 'new')
  assert.equal(sessions[0].archivedTokens, 5)
  raw = JSON.stringify({ sessions: [{ id: 'legacy-rollup', archivedTokens: 17 }] })
  assert.equal((await loadAiOrganizeSessions())[0].archivedTokens, 17)
  assert.ok(calls.every(([cmd, args]) => cmd === 'get_layout_payload' && args.key !== storage))
})

test('v1 imported ledger loads unchanged without reading normalized or damaged sessions', async t => {
  const row = {
    kind: 'history',
    id: 'h',
    taskId: 'h',
    sessionRef: 'us:' + 'b'.repeat(64),
    taskType: 'history',
    startedAt: 0,
    occurredAt: 0,
    model: null,
    status: 'completed',
    requests: 0,
    reported: {},
    total: 35,
  }
  const calls = local(
    t,
    assert.fail,
    JSON.stringify({
      version: 1,
      revision: 3,
      updatedAt: 1,
      imported: true,
      rows: { h: row },
      cleared: {},
      budget: {},
      notified: {},
    })
  )
  const all = (await access.load({})).value
  assert.equal(all.totals.totalTokens, 35)
  assert.equal(all.coverage.totalTokens, 'known')
  assert.equal(all.coverage.inputTokens, 'unknown')
  assert.match(markup(all, en), /35 Token/)
  assert.ok(calls.every(([cmd, args]) => cmd === 'get_layout_payload' && args.key === storage))
})

test('AI-01: cold and warm settings entry revalidate scope, never forward values', async () => {
  const received = []
  let close
  try {
    const item = { source: 'settings', kind: 'item', key: 'iconSize' }
    const category = { source: 'settings', kind: 'category', category: 'icons' }
    assert.ok(
      await openSettingsEntry({ ...item, value: 'ignored' }, async () => {
        close = listenSettingsEntry(h => received.push(h))
      })
    )
    assert.ok(await openSettingsEntry(category, async () => {}))
    assert.deepEqual(received, [item, category])
  } finally {
    close?.()
  }
})
