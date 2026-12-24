import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { executePiAgent } from './piAgent.ts'
import { createAiReplyStream } from './aiReplyStream.ts'
import { normalizeAiConfig } from '../../lib/aiConfigStore.ts'
import { loadAiOrganizeSessions, saveAiOrganizeSessions } from '../../lib/aiOrganizeSessions.ts'
import { historyMessages } from './agentContext.ts'
import { normalizeTurnContext } from '../../lib/aiTurnContext.ts'
import { piConnection } from './piTransport.ts'
import { runPi } from './piRuntime.ts'
import { createPlanStore, listIcons, validateGroups } from './organizePlan.ts'

const snapshot = {
  scope: 'paged',
  version: 'initial',
  icons: Array.from({ length: 128 }, (_, index) => ({ key: `id${index}`, name: `App ${index}` })),
  dock: [],
}
const group = { folder_name: '工具', icon_keys: ['id0', 'id127'] }
const config = { reasoningEffort: 'none', model: 'demo', baseUrl: 'https://example.org' }
const call = (name, args) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })

function makeRun(responses) {
  const provider = fauxProvider()
  const models = createModels()
  models.setProvider(provider.provider)
  provider.setResponses(responses)
  const events = []
  const run = {
    requestId: 'test',
    config,
    snapshot,
    messages: [{ role: 'user', content: '整理应用' }],
    model: provider.getModel(),
    streamFn: models.streamSimple.bind(models),
    signal: new AbortController().signal,
    emit: event => events.push(event),
  }
  return { run, events }
}

test('Pi reads multiple pages, handles rejected tool input and returns only a validated draft', async () => {
  const { run, events } = makeRun([
    call('icons_list', {}),
    call('icons_list', { cursor: 100 }),
    call('organize_icons', { groups: [{ ...group, icon_keys: ['id0', 'id0'] }] }),
    call('organize_icons', { groups: [group] }),
    fauxAssistantMessage('请确认草稿'),
  ])
  const result = await executePiAgent(run)
  assert.equal(result.content, '请确认草稿')
  assert.equal(result.groups.length, 1)
  assert.deepEqual(result.groups[0].icon_keys, group.icon_keys)
  assert.equal(result.leftover.length, 126)
  assert.equal(result.layoutVersion, 'initial')
  const results = events
    .filter(event => event.phase === 'toolResult')
    .map(event => JSON.parse(event.detail))
  assert.deepEqual(
    results.slice(0, 2).map(item => item.count),
    [100, 28]
  )
  assert.match(results[2].error, /Duplicate icon/)
  assert.equal(results[3].ok, true)
})

test('Pi receives icon metadata and the grid while chat retains a bounded sample and a readable layout', async () => {
  const { run, events } = makeRun([
    call('icons_list', { cursor: 60, limit: 100 }),
    call('get_layout', { page: 3 }),
    call('place_items', {
      runs: [
        { page: 3, row: 2, column: 1, keys: ['i159', 'i158'] },
        { page: 3, row: 3, column: 2, keys: ['i144', 'i145'] },
      ],
    }),
    fauxAssistantMessage('已调整草稿'),
  ])
  const icons = Array.from({ length: 159 }, (_, i) => ({
    key: 'internal-' + i,
    name: '应用' + (i + 1),
    category: '开发',
    item_type: 'shortcut',
    target_leaf: 'private.exe',
  }))
  run.snapshot = {
    ...snapshot,
    icons,
    layout: {
      items: icons.map(({ key }) => ({ type: 'icon', key })),
      slots: [...icons.map(icon => icon.key), ...Array(36).fill(null)],
      columns: 13,
      pageSize: 65,
      dockKeys: [],
    },
  }
  const received = []
  const result = await executePiAgent({
    ...run,
    streamFn(model, context, options) {
      const last = context.messages.at(-1)
      if (last.role === 'toolResult') received.push(JSON.parse(last.content[0].text))
      return run.streamFn(model, context, options)
    },
  })
  const trace = events.filter(event => event.phase === 'toolResult').map(e => JSON.parse(e.detail))
  assert.deepEqual(trace[0], {
    ok: true,
    count: 99,
    total: 159,
    nextCursor: null,
    examples: ['i61 应用61', 'i62 应用62', 'i63 应用63'],
  })
  assert.equal(received[0].icons.length, 99)
  assert.deepEqual(received[0].icons.at(-1), {
    key: 'i159',
    name: '应用159',
    category: '开发',
    type: 'shortcut',
    page: 3,
    position: 29,
  })
  assert.doesNotMatch(JSON.stringify([trace, received]), /private.exe|internal-/)
  assert.equal(received[1].grid.labels.i159, '应用159')
  assert.equal(received[1].grid.byCategory.开发.at(-1), 'i159')
  assert.equal(received[2].grid.page, 3)
  assert.match(received[2].grid.rows[1], /^i159 i158 /)
  assert.equal(result.draft.layout.slots[143], icons[158].key)
})

test('Pi can propose a website without creating a real shortcut', async () => {
  const { run } = makeRun([
    call('add_website_icon', { url: 'example.org', placement: 'dock' }),
    fauxAssistantMessage('草稿'),
  ])
  const result = await executePiAgent(run)
  assert.equal(result.website_additions[0].url, 'https://example.org/')
  assert.equal(result.website_additions[0].placement, 'dock')
  assert.deepEqual(result.leftover, [])
})

test('failed organize_icons keeps its arguments and reason after later calls, retry and reload', async t => {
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
  const invalid = { groups: [{ ...group, icon_keys: ['id0', 'id0'] }] }
  const { run } = makeRun([
    call('organize_icons', invalid),
    ...Array.from({ length: 14 }, (_, cursor) => call('icons_list', { cursor, limit: 1 })),
    call('organize_icons', { groups: [group] }),
    fauxAssistantMessage('完成'),
  ])
  const stream = createAiReplyStream(() => {})
  const result = await executePiAgent({ ...run, emit: stream.push })
  const message = {
    id: 'm',
    role: 'assistant',
    content: result.content,
    status: 'success',
    ...stream.finish(),
  }
  const legacy = {
    ...message,
    id: 'old',
    parts: undefined,
    toolCalls: message.parts.filter(part => part.type === 'tool').map(part => part.record),
  }
  await saveAiOrganizeSessions([
    { id: 's', title: 'test', messages: [message, legacy], snapshots: [] },
  ])
  const [restored] = await loadAiOrganizeSessions()
  for (const failure of [restored.messages[0].parts[0].record, restored.messages[1].toolCalls[0]]) {
    assert.equal(failure.name, 'organize_icons')
    assert.equal(failure.state, 'error')
    assert.deepEqual(JSON.parse(failure.argsText), invalid)
    assert.match(JSON.parse(failure.resultText).error, /Duplicate icon/)
  }
  assert.equal(restored.messages[0].parts.at(-2).record.state, 'success')
})

test('classification shows tool progress and preserves the text around tools without leaking arguments', async () => {
  const { run } = makeRun([
    fauxAssistantMessage(
      [fauxText('正在分组'), fauxToolCall('organize_icons', { groups: [group] })],
      { stopReason: 'toolUse' }
    ),
    fauxAssistantMessage([fauxThinking('核对分组'), fauxText('请确认')]),
  ])
  const frames = []
  const stream = createAiReplyStream(reply => frames.push(reply))
  const result = await executePiAgent({ ...run, requireGroups: true, emit: stream.push })
  assert.ok(
    frames.some(
      frame =>
        frame.active === 'tool' && frame.answer === '正在分组' && !frame.parts[1].record.resultText
    )
  )
  assert.equal(result.content, '正在分组\n\n请确认')
  assert.equal(stream.answer(), result.content)
  const saved = stream.finish()
  assert.deepEqual(
    saved.parts.map(part => (part.type === 'tool' ? part.record.name : part.text.trim())),
    ['正在分组', 'organize_icons', '核对分组', '请确认']
  )
  assert.match(saved.parts[1].record.resultText, /folders/)
})

test('publishes actual SSE reasoning and answer before the request ends', async () => {
  let send
  const frames = []
  const firstAnswer = Promise.withResolvers()
  const stream = createAiReplyStream(reply => {
    frames.push(reply)
    if (reply.answer) firstAnswer.resolve()
  })
  const { run } = makeRun([])
  const connection = piConnection({ ...config, reasoningEffort: 'medium' }, async () => {
    const body = new ReadableStream({
      start(controller) {
        send = (delta, finish_reason = null) => {
          const event = { id: 'sse', model: 'demo', choices: [{ index: 0, delta, finish_reason }] }
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
          if (finish_reason) controller.close()
        }
        send({ role: 'assistant', reasoning_content: '先核对' })
        send({ content: '第一段' })
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  })
  const pending = executePiAgent({ ...run, ...connection, emit: stream.push })
  await Promise.race([pending, firstAnswer.promise])
  assert.deepEqual(frames[0].parts, [{ type: 'reasoning', text: '先核对' }])
  assert.equal(frames.at(-1).answer, '第一段')
  assert.equal(frames.at(-1).active, 'answer')
  send({ content: '第二段' })
  send({}, 'stop')
  assert.equal((await pending).content, '第一段第二段')
  assert.equal(stream.finish().parts[0].text, '先核对')
})

test('cancelling keeps buffered tokens and clears the pending timer before retry', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const frames = []
  const stream = createAiReplyStream(reply => frames.push(reply))
  stream.push({ phase: 'token', token: 'A' })
  stream.push({ phase: 'token', token: 'B' })
  assert.equal(stream.answer(), 'AB')
  stream.finish()
  stream.reset()
  stream.push({ phase: 'token', token: 'C' })
  t.mock.timers.tick(100)
  assert.deepEqual(
    frames.map(frame => frame.answer),
    ['A', '', 'C']
  )
})

test('Pi consumes a native SSE response split inside UTF-8 text', async context => {
  globalThis.window = { crypto: globalThis.crypto }
  context.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const { run, events } = makeRun([])
  const connection = piConnection({
    ...config,
    provider: 'openai',
    compatibleProtocol: 'chat-completions',
    apiKey: 'offline-test',
  })
  mockIPC((command, { request, channel }) => {
    assert.equal(command, 'pi_stream')
    assert.equal(request.api, 'openai-completions')
    assert.equal(request.apiKey, 'offline-test')
    assert.equal(request.body.includes(request.apiKey), false)
    const chunks = [
      { delta: { role: 'assistant', content: '已整理' }, finish_reason: null },
      { delta: {}, finish_reason: 'stop' },
    ]
    channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
    for (const choice of chunks) {
      const data = JSON.stringify({ id: 'test', model: 'demo', choices: [{ index: 0, ...choice }] })
      for (const byte of new TextEncoder().encode(`data: ${data}\n\n`)) {
        channel.onmessage({ kind: 'data', bytes: [byte] })
      }
    }
    channel.onmessage({ kind: 'data', bytes: new TextEncoder().encode('data: [DONE]\n\n') })
    channel.onmessage({ kind: 'end' })
  })
  const result = await executePiAgent({ ...run, ...connection })
  assert.equal(result.content, '已整理')
  assert.equal(events.find(event => event.phase === 'token').token, '已整理')
})

function deepSeekStream(deltas, finish = 'stop') {
  const chunks = [...deltas, {}].map((delta, index) => {
    const choice = { index: 0, delta, finish_reason: index === deltas.length ? finish : null }
    return `data: ${JSON.stringify({ id: 'sse', choices: [choice] })}\n\n`
  })
  return new Response(chunks.join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function deepSeekTransport(requests) {
  return async (input, init) => {
    const request = new Request(input, init)
    requests.push({ url: request.url, body: await request.json() })
    if (requests.length === 1) {
      return deepSeekStream(
        [
          { role: 'assistant', reasoning_content: '先核对' },
          { reasoning_content: '分组。' },
          {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'organize_icons',
                  arguments: '{"groups":[',
                },
              },
            ],
          },
          {
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: '{"folder_name":"工具","icon_keys":["i1","i128"]}]}',
                },
              },
            ],
          },
        ],
        'tool_calls'
      )
    }
    return deepSeekStream([
      { role: 'assistant', reasoning_content: '检查结果。' },
      { content: '请确认' },
      { content: '草稿。' },
    ])
  }
}

test('custom Chat Completions streams an organize tool call without enabling DeepSeek mode', async () => {
  const { run } = makeRun([])
  const requests = []
  const config = normalizeAiConfig({
    provider: 'custom',
    baseUrl: 'https://gateway.example/api/v1/chat/completions/',
    model: 'gateway/deepseek-flash',
  })
  const connection = piConnection(config, deepSeekTransport(requests))
  const result = await executePiAgent({ ...run, ...connection, config, requireGroups: true })
  assert.deepEqual(result.groups[0].icon_keys, group.icon_keys)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, 'https://gateway.example/api/v1/chat/completions')
  assert.equal(requests[0].body.thinking, undefined)
  assert.ok(requests[0].body.max_tokens > 0)
  assert.equal(requests[0].body.max_completion_tokens, undefined)
  assert.equal(requests[0].body.store, undefined)
  assert.equal(requests[1].body.messages.at(-1).role, 'tool')
})

test('DeepSeek streams a tool call, returns a preview and replays reasoning across requests', async () => {
  const { run, events } = makeRun([])
  const requests = []
  const settings = normalizeAiConfig({
    provider: 'deepseek',
    reasoningEffort: 'low',
    cacheRetention: 'long',
    apiKey: 'offline-test',
    limits: { 'deepseek-flash': { maxTokens: 4096 } },
  })
  const connection = piConnection(
    { ...settings, compatibleProtocol: 'responses' },
    deepSeekTransport(requests)
  )
  const task = { ...run, ...connection, config: settings, sessionId: 'test-session' }
  const result = await executePiAgent({ ...task, requireGroups: true })
  assert.equal(result.warning, undefined)
  assert.equal(result.content, '请确认草稿。')
  assert.deepEqual(result.groups[0].icon_keys, group.icon_keys)
  assert.equal(result.draft.version, snapshot.version)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, 'https://api.deepseek.com/chat/completions')
  const { body } = requests[0]
  assert.equal(body.model, 'deepseek-flash')
  assert.equal(body.messages[0].role, 'system')
  assert.equal(body.stream, true)
  assert.equal(body.max_tokens, 4096)
  assert.deepEqual(body.thinking, { type: 'enabled' })
  assert.equal(body.reasoning_effort, 'low')
  assert.ok(body.tools.some(tool => tool.function.name === 'organize_icons'))
  assert.ok(
    body.tools.every(tool => tool.function.name !== 'commit' && !('strict' in tool.function))
  )
  for (const key of [
    'max_completion_tokens',
    'store',
    'prompt_cache_key',
    'prompt_cache_retention',
  ]) {
    assert.ok(!(key in body), key)
  }
  assert.deepEqual(
    events.filter(e => e.phase === 'token').map(e => e.token),
    ['请确认', '草稿。']
  )
  assert.equal(events.find(e => e.phase === 'toolResult').toolCallId, 'call_1')
  const [call, tool] = requests[1].body.messages.slice(-2)
  assert.equal(call.reasoning_content, '先核对分组。')
  assert.equal(call.tool_calls[0].function.name, 'organize_icons')
  assert.equal(tool.role, 'tool')
  assert.equal(tool.tool_call_id, call.tool_calls[0].id)
  assert.equal(JSON.parse(tool.content).folders, 1)

  const contextMessages = normalizeTurnContext(JSON.parse(JSON.stringify(result.contextMessages)))
  const messages = [
    ...task.messages,
    { role: 'assistant', content: result.content, contextMessages },
    { role: 'user', content: '继续' },
  ]
  const next = await executePiAgent({ ...task, messages })
  assert.equal(next.contextMessages[0].deepSeekReasoning.text, '检查结果。')
  const history = requests[2].body.messages.filter(m => m.role === 'assistant')
  assert.deepEqual(
    history.map(m => m.reasoning_content),
    ['先核对分组。', '检查结果。']
  )
  for (const override of [
    { provider: 'desktopgo' },
    { baseUrl: 'https://other.example' },
    { id: 'other' },
  ]) {
    const changed = historyMessages(messages, { ...connection.model, ...override })
    assert.doesNotMatch(JSON.stringify(changed), /先核对分组|检查结果/)
  }
})

for (const [model, effort, sent] of [
  ['deepseek-flash', 'none', undefined],
  ['deepseek-v4-pro', 'max', 'max'],
  ['gateway/alias', 'medium', 'high'],
]) {
  test(`DeepSeek sends ${model} with ${effort} reasoning through a gateway`, async () => {
    const { run } = makeRun([])
    const config = normalizeAiConfig({
      provider: 'deepseek',
      model,
      reasoningEffort: effort,
      baseUrl: 'https://gateway.example/api/v1/chat/completions/',
    })
    let request
    const connection = piConnection(config, async (input, init) => {
      request = new Request(input, init)
      return deepSeekStream([{ role: 'assistant', content: 'ok' }])
    })
    await executePiAgent({ ...run, ...connection, config })
    assert.equal(request.url, 'https://gateway.example/api/v1/chat/completions')
    const body = await request.json()
    assert.equal(body.model, model)
    assert.ok(body.max_tokens > 1)
    assert.equal(body.thinking.type, sent ? 'enabled' : 'disabled')
    assert.equal(body.reasoning_effort, sent)
  })
}

test('Pi does not accept conversational text as a classification or run a cancelled request', async () => {
  const { run } = makeRun([fauxAssistantMessage('没有分组')])
  await assert.rejects(executePiAgent({ ...run, requireGroups: true }), /没有分组/)
  await assert.rejects(executePiAgent({ ...run, signal: AbortSignal.abort() }), /abort/i)
})

test('CLI plans require the original layout, explicit apply, and unchanged state for restore', () => {
  const store = createPlanStore()
  const baseline = { items: [], slots: [], dockKeys: [] }
  const id = store.preview(snapshot, [group], baseline)
  const next = { ...snapshot, version: 'new' }
  assert.throws(() => store.resolve(id, next, false), /变更/)
  assert.throws(() => store.resolve(id, snapshot, true), /state/)
  store.resolve(id, snapshot, false).appliedVersion = next.version
  assert.throws(() => store.resolve(id, next, false), /state/)
  assert.throws(() => store.resolve(id, snapshot, true), /变更/)
  assert.equal(store.resolve(id, next, true).baseline, baseline)
  store.remove(id)
  assert.throws(() => store.resolve(id, next, true), /expired/)
})

test('CLI and Pi reject malformed groups and invalid pagination', () => {
  assert.throws(() => listIcons(snapshot, 0, 201), /limit/)
  assert.equal(listIcons(snapshot, 100).nextCursor, null)
  assert.throws(() => validateGroups([group, group], snapshot.icons), /Duplicate/)
  assert.throws(() => validateGroups([{ ...group, folder_size: '8x9' }], snapshot.icons), /size/)
  assert.throws(
    () => validateGroups([{ ...group, icon_keys: ['id0', 'missing'] }], snapshot.icons),
    /Unknown/
  )
})

test('connection tests and AI organize use the same custom protocol, model and gateway via IPC', async t => {
  globalThis.window = Object.assign(new EventTarget(), { crypto: globalThis.crypto })
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const requests = []
  mockIPC((command, { request, channel }) => {
    assert.equal(command, 'pi_stream')
    requests.push(request)
    channel.onmessage({ kind: 'head', status: 400, mime: 'application/json' })
    channel.onmessage({
      kind: 'data',
      bytes: new TextEncoder().encode('{"error":{"message":"offline"}}'),
    })
    channel.onmessage({ kind: 'end' })
  })
  for (const [compatibleProtocol, api] of [
    ['chat-completions', 'openai-completions'],
    ['responses', 'openai-responses'],
    ['anthropic-messages', 'anthropic-messages'],
  ]) {
    const config = normalizeAiConfig({
      provider: 'custom',
      compatibleProtocol,
      model: 'org/model',
      apiKey: 'mock',
      baseUrl: 'https://gateway.example/api/v1/',
    })
    for (const test of [true, false]) {
      await assert.rejects(
        runPi({
          requestId: 'offline',
          config,
          test,
          messages: [{ role: 'user', content: 'hello' }],
        }),
        /offline/
      )
      const request = requests.pop()
      assert.equal(request.api, api)
      assert.equal(request.baseUrl, 'https://gateway.example/api/v1')
      assert.equal(request.apiKey, 'mock')
      const body = JSON.parse(request.body)
      assert.equal(body.model, 'org/model')
      assert.equal(body.stream, true)
      assert.equal(Boolean(body.tools?.length), !test)
    }
  }
})

for (const [provider, compatibleProtocol, endpoint, baseUrl = config.baseUrl] of [
  ['anthropic', 'responses', '/v1/messages'],
  ['openai', 'chat-completions', '/chat/completions'],
  ['openai', 'responses', '/responses'],
  [
    'openai-compatible',
    'chat-completions',
    '/messages/chat/completions',
    'https://gateway.example/messages',
  ],
  ['custom', 'anthropic-messages', '/api/v1/messages', 'https://gateway.example/api/v1/'],
  ['custom', 'responses', '/api/v1/responses', 'https://gateway.example/api/v1/messages'],
]) {
  test(`Pi sends native tool schemas and streaming requests to ${endpoint}`, async () => {
    const { run } = makeRun([])
    run.config = normalizeAiConfig({
      ...config,
      provider,
      compatibleProtocol,
      baseUrl,
      customPrompt: '音乐工具单独归类。',
    })
    run.snapshotId = 'editable-draft'
    const contextMessages = [
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call_history', name: 'get_layout', arguments: { page: 1 } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'call_history',
        toolName: 'get_layout',
        content: [{ type: 'text', text: 'saved-grid-content' }],
        isError: false,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'read the grid' }] },
    ]
    run.messages.unshift(
      { role: 'user', content: 'read the layout' },
      { role: 'assistant', content: 'read the grid', contextMessages }
    )
    let request
    const connection = piConnection(run.config, async (input, init) => {
      request = new Request(input, init)
      return new Response('{"error":{"message":"offline"}}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    })
    await assert.rejects(executePiAgent({ ...run, ...connection }))
    assert.equal(new URL(request.url).pathname, endpoint)
    const body = await request.json()
    assert.equal(body.stream, true)
    const transcript = JSON.stringify(body.messages ?? body.input)
    assert.equal(transcript.match(/saved-grid-content/g)?.length, 1)
    assert.equal(transcript.match(/read the grid/g)?.length, 1)
    assert.equal(transcript.match(/call_history/g)?.length, 2)
    const prompt = JSON.stringify(body.system ?? body.instructions ?? body.messages ?? body.input)
    assert.match(prompt, /默认智能排版/)
    assert.match(prompt, /place_items/)
    assert.match(prompt, /grid.rows/)
    assert.match(prompt, /folders_only/)
    assert.match(prompt, /home.foldersOnly/)
    assert.match(prompt, /音乐工具单独归类。/)
    assert.match(prompt, /当前有未应用的布局/)
    const names = body.tools.map(tool => tool.name ?? tool.function.name)
    const arrange = body.tools.find(tool => (tool.name ?? tool.function?.name) === 'arrange_layout')
    assert.match(
      JSON.stringify(arrange.input_schema ?? arrange.parameters ?? arrange.function?.parameters),
      /zones.*folders_only.*balanced/
    )
    for (const name of [
      'icons_list',
      'search_icons',
      'organize_icons',
      'get_current_draft',
      'move_icons',
      'move_folder',
      'merge_folders',
      'compact_layout',
      'arrange_layout',
      'place_items',
      'add_website_icon',
    ])
      assert.ok(names.includes(name))
    assert.ok(!names.includes('commit'))
  })
}
