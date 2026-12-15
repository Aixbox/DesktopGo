import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { executePiAgent } from './piAgent.ts'
import { piConnection } from './piTransport.ts'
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

for (const [provider, compatibleProtocol, endpoint] of [
  ['anthropic', 'responses', '/v1/messages'],
  ['openai', 'chat-completions', '/chat/completions'],
  ['openai', 'responses', '/responses'],
]) {
  test(`Pi sends native tool schemas and streaming requests to ${endpoint}`, async () => {
    const { run } = makeRun([])
    let request
    const connection = piConnection(
      { ...config, provider, compatibleProtocol },
      async (input, init) => {
        request = new Request(input, init)
        return new Response('{"error":{"message":"offline"}}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
    )
    await assert.rejects(executePiAgent({ ...run, ...connection }))
    assert.equal(new URL(request.url).pathname, endpoint)
    const body = await request.json()
    assert.equal(body.stream, true)
    assert.deepEqual(
      body.tools.map(tool => tool.name ?? tool.function.name),
      ['icons_list', 'organize_icons', 'add_website_icon']
    )
  })
}
