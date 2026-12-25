import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createModels,
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { executePiAgent } from './piAgent.ts'
import { piConnection } from './piTransport.ts'
import {
  accountUsage,
  contextReadout,
  fitContext,
  historyMessages,
  initialUsage,
  compactSession,
  conversationTurns,
  sessionTurns,
  sessionUsage,
} from './agentContext.ts'
import { beginSessionRun, forkBefore, draftSnapshot } from './aiSessionRun.ts'
import { normalizeAiConfig, mergeAiModels, DEFAULT_AI_CONFIG } from '../../lib/aiConfigStore.ts'
import { resolveModelProfile } from '../../lib/aiModelProfile.ts'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { saveAiOrganizeSessions, loadAiOrganizeSessions } from '../../lib/aiOrganizeSessions.ts'
import { runPi, listenPiRuntime, listenPiUsage, piControl } from './piRuntime.ts'

const config = {
  ...DEFAULT_AI_CONFIG,
  provider: 'openai',
  compatibleProtocol: 'chat-completions',
  model: 'gpt-4o-mini',
}
const snapshot = {
  scope: 'paged',
  version: 'version',
  icons: Array.from({ length: 12 }, (_, i) => ({ key: `actual-${i}`, name: `App ${i}` })),
  dock: [],
}
const call = (name, args) => answer([fauxToolCall(name, args)], { stopReason: 'toolUse' })
const create = call('create_folder', { folder_name: 'work', icon_keys: ['i1', 'i2'] })
function mock(responses, extra = {}) {
  const provider = fauxProvider()
  const models = createModels()
  models.setProvider(provider.provider)
  provider.setResponses(responses)
  const events = [],
    checkpoints = []
  const data = {
    requestId: 'mock',
    config,
    model: provider.getModel(),
    streamFn: models.streamSimple.bind(models),
    signal: new AbortController().signal,
    snapshot,
    emit: event => events.push(event),
    messages: [{ role: 'user', content: '整理图标' }],
    checkpoint: async draft => checkpoints.push(draft),
    ...extra,
  }
  return { data, events, checkpoints, provider }
}

test('model limits prefer overrides, then discovery, then the catalog; unknown IDs remain configurable', () => {
  const selection = mergeAiModels(config, [
    { id: 'gpt-4o-mini', context_window: 16000, max_output_tokens: 2000 },
  ])
  const discovered = normalizeAiConfig({ ...config, ...selection })
  assert.equal(resolveModelProfile(config).contextWindow, 128000)
  assert.equal(resolveModelProfile(discovered).contextWindow, 16000)
  const manual = normalizeAiConfig({
    ...discovered,
    limits: { 'gpt-4o-mini': { contextWindow: 64000 } },
  })
  assert.equal(resolveModelProfile(manual).contextWindow, 64000)
  assert.equal(resolveModelProfile(manual).maxTokens, 2000)
  assert.equal(resolveModelProfile({ ...manual, model: 'custom' }).source, 'estimate')
})

test('context compacts old pairs and whole tools, while preserving the entire current request', () => {
  const model = { ...piConnection(config).model, contextWindow: 8192, maxTokens: 2048 }
  const prior = Array.from({ length: 20 }, (_, i) => [
    { role: 'user', content: `不要移动 Dock。${i}` },
    { role: 'assistant', content: '历史记录'.repeat(350) },
  ]).flat()
  const current = { role: 'user', content: 'current instruction '.repeat(150), timestamp: 50 }
  const messages = [
    { role: 'system', content: 'rules', timestamp: 0 },
    ...historyMessages(prior, model),
    current,
  ]
  const context = fitContext(messages, model)
  assert.ok(context.compacted)
  assert.equal(context.messages.at(-1).content, current.content)
  assert.match(JSON.stringify(context.messages), /不要移动 Dock/)
  assert.ok(context.tokens + context.maxTokens <= 8192)
  assert.throws(
    () => fitContext([...messages, { ...current, content: '超'.repeat(12000) }], model),
    /上下文/
  )
})

test('overflow retries the last model step once without replaying a draft tool', async () => {
  const overflow = answer('', { stopReason: 'error', errorMessage: 'context_length_exceeded' })
  const { data, checkpoints, provider } = mock(
    [create, overflow, call('icons_list', {}), answer('done')],
    {
      messages: [...conversation(8).messages, { role: 'user', content: '整理图标' }],
    }
  )
  const result = await executePiAgent(data)
  assert.equal(result.content, 'done')
  assert.equal(result.usage.compactions, 1)
  assert.equal(checkpoints.length, 1)
  assert.equal(provider.state.callCount, 4)
  const noHistory = mock([overflow, answer('ok')])
  assert.equal(
    (await executePiAgent(noHistory.data)).usage.compactions,
    0,
    'a retry with no removable input is not a compaction'
  )
  const twice = mock([overflow, overflow, answer('never')])
  await assert.rejects(executePiAgent(twice.data), /context/)
  assert.equal(twice.provider.state.callCount, 2)
})

function conversation(count, content = 'short') {
  const messages = Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    content: `${content} ${i}`,
    createdAt: i,
    status: 'success',
  }))
  return { id: 'session', title: 'sample', createdAt: 1, updatedAt: 1, messages, snapshots: [] }
}

test('length of a tool loop alone cannot compact a low-usage request or its chat history', async () => {
  const session = conversation(46)
  const run = beginSessionRun(session, 'next icons', false)
  const { data } = mock(
    [
      ...Array.from({ length: 6 }, (_, cursor) => call('icons_list', { cursor, limit: 10 })),
      answer('done'),
    ],
    { messages: run.messages, onCompactHistory: run.onCompactHistory }
  )
  const requests = []
  const result = await executePiAgent({
    ...data,
    streamFn: (model, context, options) => {
      requests.push([...context.messages])
      return data.streamFn(model, context, options)
    },
  })
  assert.equal(result.usage.compactions, 0)
  assert.equal(requests.length, 7)
  assert.equal(result.usage.requests, 7)
  assert.equal(requests[0].filter(m => m.role === 'user').length, 24)
  const pages = requests.at(-1).filter(m => m.role === 'toolResult')
  assert.equal(pages.length, 6)
  assert.equal(result.contextMessages.filter(m => m.role === 'toolResult').length, pages.length)
  assert.equal(JSON.parse(pages[0].content[0].text).icons.length, 10)
  const finished = run.update(
    { status: 'success', content: result.content },
    undefined,
    result.usage
  )
  assert.equal(finished.summary, undefined)
  assert.equal(sessionTurns(finished).length, 48)
  assert.equal(conversationTurns(finished).length, 24)
})

test('tool calls and full results are part of the next model request without rerunning the tools', async () => {
  const run = beginSessionRun(conversation(2), 'Read the remaining apps', false)
  const { data, events } = mock(
    [() => call('icons_list', { cursor: 60, limit: 100 }), () => answer('Read 99 entries.')],
    {
      snapshot: {
        ...snapshot,
        icons: Array.from({ length: 159 }, (_, i) => ({
          key: 'id' + i,
          name: 'App ' + (i + 1),
          item_type: 'shortcut',
          category: 'work',
        })),
      },
      messages: run.messages,
    }
  )
  const result = await executePiAgent(data)
  const saved = run.update(
    { status: 'success', content: result.content, contextMessages: result.contextMessages },
    undefined,
    result.usage
  )
  const readout = contextReadout(saved, data.model.id, data.model.contextWindow)
  assert.equal(result.contextMessages.filter(m => m.role === 'toolResult').length, 1)
  const reports = events.filter(event => event.usage).map(event => event.usage)
  assert.equal(reports[0].contextTokens, 0)
  assert.ok(reports[1].contextTokens > 0)
  assert.equal(reports[2].contextTokens, reports[1].contextTokens)
  assert.equal(readout.used, result.usage.totalTokens - reports[1].totalTokens)
  const next = beginSessionRun(saved, 'Continue reading icons', false)
  const followUp = mock([answer('OK')], { messages: next.messages })
  let sent
  const reply = await executePiAgent({
    ...followUp.data,
    loadSnapshot: () => assert.fail('history must not trigger a layout read'),
    snapshot: undefined,
    streamFn: (model, context, options) => {
      sent = [...context.messages]
      return followUp.data.streamFn(model, context, options)
    },
  })
  assert.equal(reply.usage.requests, 1)
  assert.equal(reply.contextMessages, undefined)
  const toolIndex = sent.findIndex(m => m.role === 'toolResult')
  const tool = sent[toolIndex]
  assert.equal(sent[toolIndex - 1].content[0].id, tool.toolCallId)
  assert.equal(JSON.parse(tool.content[0].text).icons.at(-1).name, 'App 159')
  assert.equal(sent.at(-1).content[0].text, 'Continue reading icons')
  assert.ok(reply.usage.contextTokens >= readout.used)
  const updated = next.update({ status: 'success', content: reply.content }, undefined, reply.usage)
  assert.equal(
    contextReadout(updated, data.model.id, data.model.contextWindow).used,
    reply.usage.totalTokens
  )
  assert.equal(
    sessionUsage(updated).totalTokens,
    result.usage.totalTokens + reply.usage.totalTokens
  )
  assert.equal(sent.filter(message => message.role === 'toolResult').length, 1)
  assert.equal(next.messages.at(-2).content, result.content)
})

test('crossing the input threshold compacts once and reuses the summary within and across runs', async () => {
  const session = conversation(20, 'x'.repeat(1200))
  const run = beginSessionRun(session, 'latest', false)
  const { data } = mock(
    [call('icons_list', { limit: 1 }), call('icons_list', { limit: 2 }), answer('done')],
    { messages: run.messages, onCompactHistory: run.onCompactHistory }
  )
  const model = { ...data.model, contextWindow: 9600, maxTokens: 3000 }
  const requests = []
  const result = await executePiAgent({
    ...data,
    model,
    streamFn: (m, ctx, options) => {
      requests.push(ctx.messages.filter(item => item.role === 'user').map(item => item.content))
      return data.streamFn(m, ctx, options)
    },
  })
  assert.equal(result.usage.compactions, 1)
  assert.deepEqual(requests[1], requests[0])
  assert.deepEqual(requests[2], requests[0])
  const saved = run.update({ status: 'success', content: result.content }, undefined, result.usage)
  assert.ok(saved.summary)
  const next = beginSessionRun(saved, 'follow up', false)
  const nextRun = mock([answer('ok')], { messages: next.messages, summary: next.running.summary })
  assert.equal((await executePiAgent({ ...nextRun.data, model })).usage.compactions, 0)
})

test('below 85% the full history remains intact even with a large configured output cap', () => {
  const model = { ...piConnection(config).model, contextWindow: 10000, maxTokens: 5000 }
  const messages = [
    ...historyMessages(conversation(10, 'a'.repeat(2450)).messages, model),
    { role: 'user', content: 'continue', timestamp: 100 },
  ]
  const fit = fitContext(messages, model)
  assert.ok(fit.tokens > 7500 && fit.tokens < 8500)
  assert.equal(fit.messages, messages)
  assert.equal(fit.compacted, false)
  assert.ok(fit.maxTokens > 0 && fit.maxTokens + fit.tokens <= 10000)
})

test('provider usage including cache plus new tool data drives the threshold, not cumulative task spend', () => {
  const model = { ...piConnection(config).model, contextWindow: 10000, maxTokens: 2000 }
  const request = call('icons_list', {})
  const tool = {
    role: 'toolResult',
    toolName: 'icons_list',
    toolCallId: request.content[0].id,
    content: [{ type: 'text', text: '{}' }],
    timestamp: request.timestamp,
  }
  const prefix = [
    ...historyMessages(conversation(16, 'x'.repeat(1800)).messages, model),
    { role: 'user', content: 'next', timestamp: 0 },
  ]
  function measure(cacheRead) {
    const usage = { ...request.usage, input: 100, output: 100, cacheRead, totalTokens: 0 }
    return fitContext([...prefix, { ...request, usage }, tool], model)
  }
  const low = measure(1000)
  assert.equal(low.compacted, false)
  assert.ok(low.tokens > 1200 && low.tokens < 1300)
  assert.equal(measure(8300).compacted, true)
})

test('compaction of old tool pages is not repeated after a small follow-up tool', async () => {
  const sample = {
    ...snapshot,
    icons: Array.from({ length: 161 }, (_, i) => ({
      key: `id-${i}`,
      name: `App ${i} ${'x'.repeat(110)}`,
    })),
  }
  // Pi discards usage from responses timestamped before their request prefix.
  // Create each response only after the preceding tool result is in the context.
  const page = (cursor, limit) => () => call('icons_list', { cursor, limit })
  const pages = Array.from({ length: 10 }, (_, index) => page(index * 16, 16))
  const { data } = mock([...pages, page(160, 1), () => answer('done')], {
    snapshot: sample,
  })
  const model = { ...data.model, contextWindow: 8192, maxTokens: 2048 }
  const steps = []
  const result = await executePiAgent({
    ...data,
    model,
    streamFn: (m, ctx, options) => {
      steps.push(
        ctx.messages
          .filter(item => item.role === 'toolResult')
          .map(item => JSON.parse(item.content[0].text))
      )
      return data.streamFn(m, ctx, options)
    },
  })
  assert.equal(result.usage.compactions, 1)
  assert.ok(steps.at(-2).some(page => page.compressed))
  assert.equal(
    result.contextMessages.filter(m => m.role === 'toolResult').length,
    steps.at(-1).length
  )
  assert.deepEqual(steps.at(-1).slice(0, -1), steps.at(-2))
})

test('plain turns survive the display history limit, reopening, manual compaction and a branch', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let raw
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') raw = args.payload
    else return raw
  })
  let session = conversation(48)
  for (let i = 0; i < 4; i++) {
    const run = beginSessionRun(session, `step ${i}`, false)
    session = run.update({ status: 'success', content: 'ok' }, undefined, {
      model: 'demo',
      compactions: 1,
    })
  }
  await saveAiOrganizeSessions([session])
  const [restored] = await loadAiOrganizeSessions()
  assert.equal(
    restored.summary,
    undefined,
    'tool-only compactions do not summarize conversation pairs'
  )
  assert.equal(restored.messages.length, 48)
  assert.equal(sessionTurns(restored).length, 56)
  assert.equal(sessionTurns(restored)[0].content, 'short 0')
  assert.equal(sessionTurns(forkBefore(restored, restored.messages[1].id)).length, 8)
  const compact = compactSession(restored, 2)
  assert.equal(sessionTurns(compact).length, 2)
  assert.equal(conversationTurns(compact).length, 28)
  assert.equal(conversationTurns(compact)[0].content, 'short 0')
  await saveAiOrganizeSessions([compact])
  const [reopened] = await loadAiOrganizeSessions()
  assert.deepEqual(
    conversationTurns(reopened).map(m => m.id),
    conversationTurns(compact).map(m => m.id)
  )
  assert.equal(sessionTurns(reopened).length, 2)
  assert.equal(conversationTurns(forkBefore(reopened, reopened.messages[1].id)).length, 4)
  assert.equal(compactSession(compact, 2), compact)
})

test('old plain turn pairs remain navigable after compaction, but interrupted text is not sent as history', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const old = conversation(48)
  old.earlierTurns = [
    { role: 'user', content: 'old prompt' },
    { role: 'assistant', content: 'old answer' },
  ]
  old.messages[1].status = 'interrupted'
  let payload = JSON.stringify({ sessions: [old] })
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const [loaded] = await loadAiOrganizeSessions()
  const run = beginSessionRun(compactSession(loaded, 2), 'new', false)
  const session = run.update({ status: 'success', content: 'done' })
  await saveAiOrganizeSessions([session])
  const [restored] = await loadAiOrganizeSessions()
  assert.equal(conversationTurns(restored).length, 26)
  assert.equal(conversationTurns(restored)[0].content, 'old prompt')
  assert.equal(restored.archivedMessages[3].status, 'interrupted')
  assert.deepEqual(
    sessionTurns(restored).map(m => m.content),
    ['short 46', 'short 47', 'new', 'done']
  )
})

test('valid checkpoints survive a truncated final response', async () => {
  const { data } = mock([create, answer('partial', { stopReason: 'length' })])
  const result = await executePiAgent(data)
  assert.match(result.warning, /过长/)
  assert.deepEqual(result.groups[0].icon_keys, ['actual-0', 'actual-1'])
})

test('a long task can pass the old turn, call and cumulative token ceilings and still create its draft', async () => {
  const icons = Array.from({ length: 175 }, (_, i) => ({
    key: `id-${i}`,
    name: `App ${i} ${'x'.repeat(80)}`,
  }))
  const { data, checkpoints, provider } = mock(
    [
      ...icons.map((_, cursor) => call('icons_list', { cursor, limit: 1 })),
      create,
      answer('finished'),
    ],
    { snapshot: { ...snapshot, icons } }
  )
  const result = await executePiAgent({
    ...data,
    model: { ...data.model, contextWindow: 8192, maxTokens: 2048 },
  })
  assert.equal(result.content, 'finished')
  assert.equal(result.warning, undefined)
  assert.equal(provider.state.callCount, 177)
  assert.equal(checkpoints.length, 1)
  assert.ok(result.usage.totalTokens > 100000)
  assert.ok(result.usage.compactions > 0)
  assert.deepEqual(result.groups[0].icon_keys, ['id-0', 'id-1'])
})

test('repeated reads and correctable tool errors give feedback without terminating the loop', async () => {
  const retry = call('rename_folder', { folder: 'missing', name: 'work' })
  const { data, events } = mock([
    ...Array.from({ length: 4 }, () => call('get_current_draft', {})),
    retry,
    retry,
    retry,
    create,
    call('get_current_draft', {}),
    answer('corrected'),
  ])
  const hints = []
  const result = await executePiAgent({
    ...data,
    streamFn: (model, context, options) => {
      const last = context.messages.at(-1)
      if (last.role === 'toolResult' && last.content.length > 1)
        hints.push(last.content.at(-1).text)
      return data.streamFn(model, context, options)
    },
  })
  assert.ok(hints.some(text => text.includes('相同')))
  assert.equal(
    events.filter(event => event.phase === 'toolResult' && JSON.parse(event.detail).ok === false)
      .length,
    3
  )
  assert.equal(result.content, 'corrected')
  assert.equal(result.warning, undefined)
  assert.equal(result.groups.length, 1)
})

test('truncated tool arguments are never executed; the model can correct them next turn', async () => {
  const truncated = answer(
    [fauxToolCall('create_folder', { folder_name: 'incomplete', icon_keys: ['i3', 'i4'] })],
    { stopReason: 'length' }
  )
  const { data, checkpoints } = mock([truncated, create, answer('done')])
  const result = await executePiAgent(data)
  assert.equal(result.content, 'done')
  assert.equal(result.warning, undefined)
  assert.equal(checkpoints.length, 1)
  assert.deepEqual(
    result.groups.map(group => group.folder_name),
    ['work']
  )
})

test('completion and reopen display the measured window while cumulative usage spans all requests', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let payload
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const run = beginSessionRun(conversation(4), 'question', false)
  const usage = initialUsage({ id: 'demo', contextWindow: 128000 })
  usage.systemTokens = 900
  accountUsage(usage, {
    input: 3000,
    cacheRead: 1000,
    cacheWrite: 0,
    output: 100,
    totalTokens: 4100,
  })
  accountUsage(usage, {
    input: 15000,
    cacheRead: 4000,
    cacheWrite: 500,
    output: 500,
    totalTokens: 20000,
  })
  const running = contextReadout(run.running, 'demo', 128000, usage)
  assert.equal(running.used, 20000)
  const finished = run.update({ status: 'success', content: 'done' }, undefined, usage)
  assert.equal(sessionUsage(finished, usage).totalTokens, 24100)
  await saveAiOrganizeSessions([finished])
  const [restored] = await loadAiOrganizeSessions()
  for (const session of [finished, restored]) {
    const idle = contextReadout(session, 'demo', 128000)
    assert.equal(idle.used, running.used)
    assert.equal(sessionUsage(session).totalTokens, 24100)
    assert.equal(contextReadout(session, 'another', 128000).used, undefined)
    assert.equal(contextReadout(session, 'demo', 8192).used, undefined)
    assert.equal(contextReadout(compactSession(session, 2), 'demo', 128000).used, undefined)
  }
})

test('missing or partial reports cannot turn a budget estimate into measured context', () => {
  const usage = initialUsage({ id: 'demo', contextWindow: 128000 })
  usage.contextTokens = 25000
  const reply = answer('输出'.repeat(100))
  accountUsage(usage, reply.usage, reply)
  assert.equal(usage.contextTokens, 0)
  assert.equal(usage.contextEstimated, true)
  assert.equal(usage.totalTokens, 0)
  const read = () => contextReadout(null, 'demo', 128000, usage).used
  assert.equal(read(), undefined)
  accountUsage(usage, { ...reply.usage, input: 100, totalTokens: 100 }, reply)
  assert.equal(read(), undefined)
  accountUsage(usage, { ...reply.usage, output: 20, totalTokens: 20 }, reply)
  assert.equal(read(), undefined)
  accountUsage(
    usage,
    { ...reply.usage, input: 100, output: 20, cacheRead: 60, cacheWrite: 10 },
    reply
  )
  assert.equal(read(), 190)
  accountUsage(usage, { ...reply.usage, totalTokens: 234 }, reply)
  assert.equal(read(), 234)
})

test('session totals include archived usage once, not once per checkpoint', () => {
  const session = conversation(48)
  session.messages[1].usage = { model: 'demo', totalTokens: 500 }
  const run = beginSessionRun(session, 'next', false)
  const live = { model: 'demo', totalTokens: 250 }
  const checkpoint = run.update({ status: 'running' }, undefined, live)
  assert.equal(sessionUsage(checkpoint, live).totalTokens, 750)
  const finished = run.update({ status: 'success', content: 'done' }, undefined, live)
  assert.equal(sessionUsage(finished).totalTokens, 750)
})

test('usage breakdowns span archived, failed and live turns through compaction, reload and a fork', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let payload
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const session = conversation(48, 'history'.repeat(50))
  session.archivedTokens = 700
  const makeUsage = factor => ({
    ...initialUsage({ id: 'demo', contextWindow: 128000 }),
    systemTokens: 600,
    contextTokens: 125,
    contextEstimated: false,
    inputTokens: 100 * factor,
    outputTokens: 25 * factor,
    cachedTokens: 50 * factor,
    cacheWriteTokens: 12 * factor,
    totalTokens: 125 * factor,
    requests: factor,
    compactions: 1,
  })
  session.messages[1].usage = makeUsage(1)
  session.messages[3].usage = makeUsage(2)
  session.messages[3].status = 'failed'
  const run = beginSessionRun(session, 'current', false)
  const live = makeUsage(3)
  const checkpoint = run.update(
    { status: 'running', content: 'placeholder'.repeat(1000) },
    undefined,
    makeUsage(1)
  )
  const readout = contextReadout(checkpoint, 'demo', 128000, live)
  assert.equal(readout.used, live.contextTokens)
  const finished = run.update({ status: 'success', content: 'done' }, undefined, live)
  const compact = compactSession(finished, 2)
  const compactContext = contextReadout(compact, 'demo', 128000)
  assert.equal(compactContext.used, undefined)
  await saveAiOrganizeSessions([compact])
  const [restored] = await loadAiOrganizeSessions()
  for (const totals of [
    sessionUsage(checkpoint, live),
    sessionUsage(finished, live),
    sessionUsage(restored),
  ]) {
    assert.equal(totals.inputTokens, 600)
    assert.equal(totals.outputTokens, 150)
    assert.equal(totals.totalTokens, 1450)
    assert.equal(totals.cachedTokens, 300)
    assert.equal(totals.cacheWriteTokens, 72)
    assert.equal(totals.requests, 6)
    assert.equal(totals.compactions, 3)
    assert.equal(totals.legacyTokens, 700)
  }
  const fork = forkBefore(restored, restored.messages.at(-1).id)
  assert.equal(sessionUsage(fork).totalTokens, 1075)
  assert.equal(sessionUsage(fork).requests, 3)
})

test('summary and interruption survive reopening, while regeneration excludes later turns', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let payload
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const messages = Array.from({ length: 10 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    content: `${i} 不要移动 Dock`,
    createdAt: i,
    status: 'success',
  }))
  const session = { id: 'session', title: 'A', messages, snapshots: [], createdAt: 1, updatedAt: 1 }
  const compact = compactSession(session, 2)
  assert.equal(sessionTurns(compact).length, 2)
  assert.match(compact.summary, /Dock/)
  assert.equal(forkBefore(compact, 'm5').summary, undefined)
  assert.equal(forkBefore(compact, 'm5').messages.length, 4)
  const execution = beginSessionRun(compact, 'next', true)
  const { draft, usage } = await executePiAgent(mock([create, answer('done')]).data)
  await saveAiOrganizeSessions([
    execution.update({ status: 'running' }, draftSnapshot(draft, execution.runId, 'next'), usage),
  ])
  const [restored] = await loadAiOrganizeSessions()
  assert.equal(restored.messages.at(-1).status, 'interrupted')
  assert.equal(restored.messages.at(-1).usage.requests, 2)
  assert.equal(restored.snapshots[0].layout.items[0].name, 'work')
  assert.equal(sessionTurns(restored).length, 2)
})

function sse(content) {
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 110,
        completion_tokens: 12,
        total_tokens: 122,
        prompt_tokens_details: { cached_tokens: 80 },
      },
    },
  ]
  return new Response(
    chunks
      .map(item => `data: ${JSON.stringify({ id: 'offline', model: 'demo', ...item })}\n\n`)
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  )
}

test('native chat preserves roles, stable cache identifiers, reported tokens and bounded rate-limit retry', async () => {
  const requests = []
  const connection = piConnection(config, async (input, init) => {
    requests.push(await new Request(input, init).json())
    if (requests.length === 1)
      return new Response('{"error":{"message":"retry"}}', {
        status: 429,
        headers: { 'retry-after-ms': '1', 'content-type': 'application/json' },
      })
    return sse('ok')
  })
  const { data } = mock([], {
    ...connection,
    sessionId: 'stable',
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'again' },
    ],
  })
  const result = await executePiAgent(data)
  assert.equal(requests.length, 2)
  assert.deepEqual(
    requests[1].messages.slice(-3).map(m => m.role),
    ['user', 'assistant', 'user']
  )
  assert.equal(requests[1].prompt_cache_key, 'stable')
  assert.equal(result.usage.inputTokens, 110)
  assert.equal(result.usage.cachedTokens, 80)
  assert.equal(result.usage.totalTokens, 122)
  assert.equal(contextReadout(null, config.model, 128000, result.usage).used, 122)
})

test('ordinary chat works without touching a launchpad or fetching preferences', async t => {
  globalThis.window = Object.assign(new EventTarget(), { crypto: globalThis.crypto })
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const calls = [],
    usage = [],
    events = []
  const record = e => usage.push(e)
  t.after(listenPiUsage(record))
  t.after(listenPiRuntime(e => events.push(e)))
  let actual
  mockIPC(async (command, { channel, requestId }) => {
    calls.push(command)
    actual = requestId
    assert.ok(piControl('offline'))
    if (command !== 'pi_stream') throw new Error(command)
    channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
    channel.onmessage({ kind: 'data', bytes: new Uint8Array(await sse('ok').arrayBuffer()) })
    channel.onmessage({ kind: 'end' })
  })
  const result = await runPi({
    requestId: 'offline',
    config,
    onUsage: record,
    messages: [{ role: 'user', content: 'hello' }],
  })
  assert.equal(result.content, 'ok')
  assert.deepEqual(calls, ['pi_stream'])
  assert.equal(piControl('offline'), undefined)
  assert.deepEqual(
    usage.map(e => e.kind),
    ['task', 'model', 'model', 'task']
  )
  assert.deepEqual(
    usage.map(e => e.status),
    ['running', 'running', 'completed', 'completed']
  )
  assert.equal(usage[1].requestId, actual)
  assert.equal(usage[2].requestId, actual)
  assert.equal(usage[2].reported.inputTokens, 110)
  assert.deepEqual(usage[2].missing, ['cacheWriteTokens'])
  assert.deepEqual(
    events.map(e => e.phase),
    ['model', 'completed']
  )
})

test('a 4K gateway reserves a usable answer and can opt out of cache hints', async () => {
  const settings = {
    ...config,
    cacheRetention: 'none',
    model: 'local',
    limits: { local: { contextWindow: 4096 } },
  }
  let body
  const connection = piConnection(settings, async (_, init) => {
    body = JSON.parse(init.body)
    return sse('local')
  })
  const { data } = mock([], { ...connection, config: settings, sessionId: 'do-not-send' })
  const result = await executePiAgent(data)
  assert.equal(result.content, 'local')
  assert.ok((body.max_completion_tokens ?? body.max_tokens) > 256)
  assert.equal(body.prompt_cache_key, undefined)
})

test('non-retryable authentication failures send only one request', async () => {
  let attempts = 0
  const connection = piConnection(config, async () => {
    attempts++
    return new Response('{"error":{"message":"unauthorized"}}', {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  })
  await assert.rejects(executePiAgent(mock([], { ...connection }).data), /401/)
  assert.equal(attempts, 1)
})

test('large tools compact by whole pages without dropping the latest batch or leaving orphan results', () => {
  const model = { ...piConnection(config).model, contextWindow: 8192, maxTokens: 1024 }
  const messages = [
    { role: 'system', content: 'rules', timestamp: 0 },
    { role: 'user', content: 'all icons', timestamp: 1 },
  ]
  for (let i = 0; i < 12; i++) {
    const id = `call-${i}`
    const request = answer([fauxToolCall('icons_list', { cursor: i * 100 }, { id })], {
      stopReason: 'toolUse',
    })
    const rows = Array.from({ length: 100 }, (_, j) => ({
      key: `i${i * 100 + j}`,
      name: 'Test app',
    }))
    messages.push(request, {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'icons_list',
      content: [
        {
          type: 'text',
          text: JSON.stringify({ icons: rows, total: 1200, nextCursor: (i + 1) * 100 }),
        },
      ],
      isError: false,
      timestamp: i + 2,
    })
  }
  const fit = fitContext(messages, model)
  assert.equal(fit.compacted, true)
  assert.ok(fit.tokens + fit.maxTokens <= model.contextWindow)
  const batches = fit.messages.slice(2)
  for (let i = 0; i < batches.length; i += 2)
    assert.equal(batches[i].content[0].id, batches[i + 1].toolCallId)
  assert.equal(JSON.parse(batches.at(-1).content[0].text).icons.length, 100)
})
