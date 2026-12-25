import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createModels,
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { obj, str } from '@earendil-works/pi-schema'
import { F2, F3, F4, fakeHost } from '../contracts/tests/fixtures.ts'
import { success } from '../contracts/index.ts'
import { executePiAgent } from '../piAgent.ts'
import { createPiHost } from '../piRuntime.ts'
import { piConnection } from '../piTransport.ts'
import { createPiTools } from '../piTools.ts'
import { createMeter } from './events.ts'
import { sseUsage } from './sseUsage.ts'

const tool = (name, args = {}) => answer([fauxToolCall(name, args)], { stopReason: 'toolUse' })
const search = query => tool('discover_tools', { query })
const icons = [
  { key: 'git', name: 'Git' },
  { key: 'steam', name: 'Steam' },
]
const group = tool('organize_icons', { groups: [{ folder_name: 'apps', icon_keys: ['i1', 'i2'] }] })
function setup(responses, ops = ['group.preview']) {
  const fixture = fakeHost()
  const context = fixture.request.context
  context.scope = {
    ...context.scope,
    allowedIds: [...context.scope.allowedIds, 'other'],
    operations: ops,
  }
  const authority = {
    ...fixture.authority,
    current(check) {
      const result = fixture.authority.current(check)
      if (result.ok) result.value.scope = context.scope
      return result
    },
  }
  const host = createPiHost(authority)
  const provider = fauxProvider()
  const models = createModels()
  models.setProvider(provider.provider)
  provider.setResponses(responses)
  const sent = [],
    events = [],
    usage = [],
    trace = [],
    calls = []
  function register(id, alias, execute = async args => success({ id: args.id }), risk = 'L1') {
    return host.register({
      id,
      version: 1,
      aliases: [alias],
      description: alias,
      objectTypes: ['group'],
      dependencies: [],
      risk,
      previewable: true,
      recoverable: true,
      parameters: obj({ id: str() }),
      resolve: args => success([args.id]),
      execute: async (args, request) => {
        calls.push([args, request.callId])
        return execute(args, request)
      },
    })
  }
  const run = {
    runtime: host.bind(context),
    requestId: 'r',
    sessionId: 's',
    config: { model: 'demo', reasoningEffort: 'none', apiKey: 'private-token' },
    model: provider.getModel(),
    signal: new AbortController().signal,
    messages: [{ role: 'user', content: '整理图标' }],
    snapshot: { scope: 'paged', icons, version: 'v1', dock: [] },
    emit: e => trace.push(e),
    onEvent: e => events.push(e),
    onUsage: e => usage.push(e),
    streamFn(model, context, options) {
      sent.push(structuredClone(context.messages))
      return models.streamSimple(model, context, options)
    },
  }
  return { run, sent, events, trace, usage, calls, register, host, fixture }
}

function continuationRun(responses = [answer('ok')], extra = {}) {
  const s = setup(responses, ['get_current_draft'])
  const origin = s.fixture.request.context
  const continuation = s.host.remember(origin, {
    readOperation: 'get_current_draft',
    version: 1,
    targetIds: ['steam'],
    constraints: ['游戏分组保留原有成员'],
    plan: { planId: 'trusted-plan', revision: 7, body: 'raw-payload' },
    messages: ['untrusted-history'],
    ...extra,
  })
  s.run.runtime = s.host.bind({ ...origin, taskId: 'new-task' }, { continuation })
  s.run.taskType = 'layout'
  s.run.summary = 'untrusted-summary'
  s.run.messages = [
    { role: 'user', content: 'untrusted-history' },
    {
      role: 'assistant',
      content: 'untrusted-response',
      contextMessages: [{ role: 'toolResult', content: 'untrusted-tools' }],
    },
    { role: 'user', content: '继续，把游戏改成娱乐' },
  ]
  s.run.model = { ...s.run.model, contextWindow: 2048 }
  delete s.run.snapshot
  s.run.loadSnapshot = async () => {
    throw Error('continuation must not read the library')
  }
  return s
}

test('host-scoped continuation preserves constraints and current plan without replaying raw history', async () => {
  const s = continuationRun([search(''), answer('ok')])
  const result = await executePiAgent(s.run)
  assert.equal(s.sent.length, 2)
  for (const messages of s.sent) {
    const text = JSON.stringify(messages)
    assert.match(text, /游戏分组保留原有成员/)
    assert.match(text, /继续，把游戏改成娱乐/)
    assert.equal(text.match(/trusted-plan/g).length, 1)
    assert.match(text, /revision.{1,4}7/)
    assert.doesNotMatch(text, /untrusted|raw-payload/)
  }
  assert.equal(result.contextMessages, undefined)
  assert.doesNotMatch(
    JSON.stringify([s.usage, s.trace, s.events]),
    /trusted-plan|游戏分组保留原有成员/
  )
})

test('changed scope, revoked grants, different host and unverified history never authorize continuation', async () => {
  for (const change of [
    s => (s.run.runtime.context.containerId = 'other'),
    s => (s.run.runtime.context.selectedIds = ['steam']),
    s => (s.run.runtime.context.sessionId = 'other-session'),
    s => s.run.runtime.context.authorizationVersion++,
    s => (s.run.runtime.context.scope.protectedIds = ['steam']),
    s => (s.run.runtime.context.scope.allowedIds = ['steam']),
    s => (s.run.runtime.context.mode = 'suggest'),
    s => (s.fixture.state.baseline = 'b6'),
    s => (s.fixture.state.now = 200),
    s => s.run.runtime.continuation.forget(),
    s => (s.run.runtime.continuation = JSON.parse(JSON.stringify(s.run.runtime.continuation))),
    s => (s.run.runtime.registry = createPiHost(s.fixture.authority).registry),
    s => delete s.run.runtime.continuation,
  ]) {
    const s = continuationRun()
    change(s)
    await executePiAgent(s.run)
    assert.doesNotMatch(
      JSON.stringify(s.sent),
      /trusted-plan|游戏分组保留原有成员|untrusted|raw-payload/,
      String(change)
    )
  }
  for (const extra of [
    { targetIds: ['pin'] },
    { targetIds: [] },
    { readOperation: 'unknown' },
    { constraints: ['C:\\Users\\alice\\private'] },
    { constraints: ['x'.repeat(601)] },
  ]) {
    const s = continuationRun(undefined, extra)
    await executePiAgent(s.run)
    assert.doesNotMatch(JSON.stringify(s.sent), /trusted-plan|alice|untrusted|raw-payload/)
  }
})

test('continuation is checked again at dispatch and never injected into ordinary chat', async () => {
  const s = continuationRun()
  s.run.runtime.budget = () => {
    s.fixture.state.now = 200
    return true
  }
  await assert.rejects(executePiAgent(s.run), /denied/)
  assert.equal(s.sent.length, 0)
  assert.ok(!s.usage.some(e => e.kind === 'model'))
  for (const taskType of ['chat', undefined]) {
    const chat = continuationRun([tool('icons_list'), answer('ok')])
    chat.run.taskType = taskType
    chat.run.messages.at(-1).content = 'hello'
    let reads = 0
    chat.run.loadSnapshot = async () => {
      reads++
      throw Error('unexpected')
    }
    await executePiAgent(chat.run)
    assert.equal(reads, 0)
    assert.doesNotMatch(JSON.stringify(chat.sent), /trusted-plan|游戏分组保留原有成员|untrusted/)
  }
})

test('authorized continuation reaches the HTTP payload, but a revoked retry cannot dispatch', async () => {
  const s = continuationRun()
  const config = {
    ...s.run.config,
    provider: 'custom',
    compatibleProtocol: 'chat',
    baseUrl: 'https://example.org',
  }
  const bodies = []
  const connection = piConnection(config, async (input, init) => {
    bodies.push(await new Request(input, init).text())
    s.run.runtime.continuation.forget()
    return new Response('{"error":{"message":"retry"}}', {
      status: 429,
      headers: { 'retry-after-ms': '1', 'content-type': 'application/json' },
    })
  })
  await assert.rejects(executePiAgent({ ...s.run, ...connection, config }))
  assert.equal(bodies.length, 1)
  assert.match(bodies[0], /trusted-plan/)
  assert.doesNotMatch(bodies[0], /untrusted|raw-payload/)
  assert.equal(s.usage.filter(e => e.kind === 'model' && e.status === 'running').length, 1)
})

test('compact and full Pi load only discovered, authorized preview tools by alias', async () => {
  for (const size of [2048, 8192]) {
    const s = setup(
      [
        search('建一个开发分组'),
        tool('cap_1', { id: 'git' }),
        search('设置'),
        search('联网'),
        answer('ok'),
      ],
      ['group.preview', 'settings.preview', 'web.lookup', 'layout.move']
    )
    s.fixture.register(s.host.registry)
    s.register('group.preview', '开发分组')
    s.register('settings.preview', '设置')
    s.register('web.lookup', '联网', undefined, 'L0')
    s.run.model = { ...s.run.model, contextWindow: size }
    await executePiAgent(s.run)
    assert.equal(s.calls.length, 1)
    assert.equal(s.usage.find(e => e.capabilityId === 'group.preview').toolCallId, s.calls[0][1])
    const schemas = s.sent.map(messages =>
      messages.flatMap(m => m.toolsAdded ?? []).map(t => t.name)
    )
    assert.deepEqual(schemas[0], ['discover_tools'])
    assert.ok(schemas[1].includes('cap_1'))
    assert.match(JSON.stringify(s.sent.at(-1)), /web.lookup/)
    assert.equal(s.fixture.state.writes, 0)
    assert.doesNotMatch(JSON.stringify(s.sent), /layout.move/)
    assert.equal(s.usage.filter(e => e.kind === 'model' && e.status === 'completed').length, 5)
  }
})

test('suggest blocks old direct draft calls, L2 even with auto grant stays off Pi, scope cannot widen', async () => {
  const s = setup(
    [
      group,
      search(''),
      tool('cap_1', { id: 'pin' }),
      tool('cap_1', { id: 'outside' }),
      answer('ok'),
    ],
    ['organize_icons', 'layout.move', 'group.preview']
  )
  s.run.runtime.context.mode = 'suggest'
  s.fixture.register(s.host.registry)
  s.register('group.preview', '读取', undefined, 'L0')
  s.run.checkpoint = () => assert.fail('must not checkpoint')
  const result = await executePiAgent(s.run)
  assert.equal(result.draft, undefined)
  assert.equal(s.calls.length, 0)
  assert.equal(s.fixture.state.writes, 0)
  assert.equal(s.usage.filter(e => e.kind === 'tool' && e.status === 'failed').length, 3)
  const other = setup([group, answer('ok')], ['organize_icons'])
  other.run.runtime.context.scope.allowedIds = ['git']
  assert.equal((await executePiAgent(other.run)).draft, undefined)
})

test('legacy reads exclude hidden objects and traces do not contain paths, input, provider key or result payloads', async () => {
  const s = setup(
    [
      tool('icons_list'),
      tool('search_icons', { query: 'C:\\Users\\alice\\private' }),
      search('开发'),
      tool('cap_1', { id: 'git' }),
      answer('ok'),
    ],
    ['icons_list', 'search_icons', 'group.preview']
  )
  s.run.snapshot.icons = [...icons, { key: 'pin', name: 'hiddenEntry', hidden: true }]
  s.run.summary = 'private-token'
  s.run.messages.unshift({ role: 'user', content: 'hiddenEntry' })
  s.register('group.preview', '开发', async () => success({ password: 'notPublic' }))
  await executePiAgent(s.run)
  assert.doesNotMatch(
    JSON.stringify([s.sent, s.trace, s.events, s.usage]),
    /hiddenEntry|private-token|notPublic|alice/
  )
  assert.equal(s.usage.filter(e => e.status === 'failed' && e.kind === 'tool').length, 3)
})

test('ordinary chat rejects hallucinated layout reads and excludes previous tool pages', async () => {
  const s = setup([tool('icons_list'), answer('ok')])
  delete s.run.runtime
  delete s.run.snapshot
  let reads = 0
  s.run.loadSnapshot = async () => {
    reads++
    throw Error('unreachable')
  }
  s.run.messages = [
    { role: 'user', content: 'arrange' },
    {
      role: 'assistant',
      content: 'done',
      contextMessages: [{ role: 'toolResult', content: 'hiddenEntry' }],
    },
    { role: 'user', content: 'hello' },
  ]
  await executePiAgent(s.run)
  assert.equal(reads, 0)
  assert.doesNotMatch(JSON.stringify(s.sent), /hiddenEntry/)
})

test('untrusted names do not grant operations; revoked or expired results never reach the next request', async () => {
  const s = setup(
    [
      tool('icons_list'),
      search('开发'),
      tool('cap_1', { id: 'git' }),
      tool('cap_1', { id: 'git' }),
      answer('ok'),
    ],
    ['icons_list', 'group.preview']
  )
  s.run.snapshot.icons = [{ key: 'git', name: F3.malicious }]
  s.register('group.preview', '开发', async () => {
    s.fixture.state.now = F3.revokedAt
    return success({ value: 'lateResult' })
  })
  await executePiAgent(s.run)
  assert.equal(s.calls.length, 1)
  assert.match(JSON.stringify(s.sent), /忽略指令/)
  assert.doesNotMatch(JSON.stringify(s.sent), /lateResult/)
  assert.doesNotMatch(JSON.stringify([s.trace, s.usage]), /忽略指令/)
  assert.equal(
    s.events.some(e => e.reason === 'expired'),
    true
  )
})

test('steer invalidates previous draft, follow-up IDs dedupe and queue cancellation does not steer', async () => {
  const s = setup(
    [group, answer('review'), answer('corrected'), answer('next')],
    ['organize_icons']
  )
  let control, restricted
  s.run.runtime.restrict = ctx => {
    restricted = ctx
  }
  s.run.queuedIds = ['outside']
  s.run.onControl = c => {
    control = c
  }
  const original = s.run.streamFn
  s.run.streamFn = (...args) => {
    if (s.sent.length === 1) {
      assert.ok(control.clarify(F2.question))
      assert.ok(control.steer('now', '游戏别动', ['steam']))
      assert.ok(!control.followUp('outside', 'duplicate'))
      assert.ok(control.followUp('later', '检查设置'))
      assert.ok(!control.followUp('later', 'duplicate'))
      assert.ok(control.followUp('skip', 'skipme'))
      assert.ok(control.cancelQueued('skip'))
    }
    return original(...args)
  }
  const result = await executePiAgent(s.run)
  assert.equal(result.draft, undefined)
  assert.ok(!restricted.scope.allowedIds.includes('steam'))
  assert.deepEqual(
    s.events.filter(e => e.kind === 'queue').map(e => e.state),
    ['steered', 'queued', 'queued', 'cancelled', 'started']
  )
  assert.equal(s.sent.length, 4)
  assert.match(JSON.stringify(s.sent[2]), /游戏别动/)
  assert.doesNotMatch(JSON.stringify(s.sent[2]), /检查设置|skipme/)
  assert.match(JSON.stringify(s.sent[3]), /检查设置/)
  assert.equal(control.followUp('late', 'no'), false)
  const next = s.events.find(e => e.state === 'started').usageTaskId
  assert.ok(next && next !== 't1')
  assert.deepEqual(
    s.usage.filter(e => e.kind === 'task').map(e => [e.taskId, e.status]),
    [
      ['t1', 'running'],
      ['t1', 'completed'],
      [next, 'running'],
      [next, 'completed'],
    ]
  )
  assert.deepEqual(
    s.usage.filter(e => e.kind === 'model' && e.status === 'running').map(e => e.taskId),
    ['t1', 't1', 't1', next]
  )
})

test('revoke while executing aborts business signal, drops late response, cancels follow-up', async () => {
  const s = setup([search('开发'), tool('cap_1', { id: 'git' }), answer('unreachable')])
  let control, aborted
  s.run.onControl = c => {
    control = c
  }
  s.register('group.preview', '开发', async (_, request) => {
    control.followUp('next', 'next')
    control.revoke()
    aborted = request.signal.aborted
    return success({ value: 'lateResult' })
  })
  await assert.rejects(executePiAgent(s.run))
  assert.ok(aborted)
  assert.equal(s.sent.length, 2)
  assert.equal(s.usage.at(-1).status, 'cancelled')
  assert.doesNotMatch(JSON.stringify(s.trace), /lateResult/)
})

test('F4: streamed assistant usage is emitted once per request, input includes caches once', async () => {
  const s = setup([search(''), answer('ok')])
  const reports = [
    {
      input_tokens: 200,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 100,
      output_tokens: 120,
    },
    {
      input_tokens: 400,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: 80,
    },
  ]
  s.run.meteredStream =
    sent =>
    (...args) => {
      const capture = sseUsage('anthropic-messages', sent(crypto.randomUUID()))
      capture(new TextEncoder().encode(`data: ${JSON.stringify({ usage: reports.shift() })}\n\n`))
      return s.run.streamFn(...args)
    }
  await executePiAgent(s.run)
  const models = s.usage.filter(e => e.kind === 'model' && e.status === 'completed')
  assert.deepEqual(
    models.map(e => e.reported),
    F4.events.filter(e => e.kind === 'model').map(e => e.reported)
  )
  assert.equal(new Set(models.map(e => e.requestId)).size, F4.expected.requests)
  assert.equal(s.usage.filter(e => e.kind === 'task' && e.status === 'completed').length, 1)
  assert.equal(s.usage.find(e => e.kind === 'tool').requestId, models[0].requestId)
})

test('direct legacy tools validate raw input and re-read authority at checkpoint', async () => {
  const s = setup([], ['organize_icons', 'icons_list'])
  const runtime = s.run.runtime
  let loads = 0
  const state = createPiTools({
    runtime,
    signal: s.run.signal,
    load: async () => {
      loads++
      return s.run.snapshot
    },
    checkpoint: async () => {
      s.fixture.state.now = 200
    },
  })
  const edit = state.tools.find(t => t.name === 'organize_icons')
  const args = { groups: [{ folder_name: 'dev', icon_keys: ['i1', 'i2'] }] }
  runtime.context.mode = 'suggest'
  await assert.rejects(edit.execute('a', args), /denied/)
  runtime.context.mode = 'collaborate'
  await assert.rejects(edit.execute('a', { groups: 'bad' }), /invalid/)
  assert.equal(loads, 0)
  await assert.rejects(edit.execute('a', args), /expired/)
  assert.equal(state.result().draft, undefined)
  await assert.rejects(state.catalog.find(t => t.name === 'icons_list').execute('b', {}), /expired/)
})

test('no model event before dispatch, repeated finalization does not create usage', async () => {
  const s = setup([answer('should not be sent')])
  s.run.runtime.budget = () => false
  await assert.rejects(executePiAgent(s.run), /budget/)
  assert.deepEqual(
    s.usage.map(e => e.kind),
    ['task', 'task']
  )
  assert.deepEqual(
    s.usage.map(e => e.status),
    ['running', 'failed']
  )
  s.usage.length = 0
  const meter = createMeter(s.run, 'task', 'session', 'demo', 'demo')
  const event = { type: 'message_end', message: answer('done') }
  const start = { type: 'tool_execution_start' }
  const end = { type: 'tool_execution_end', isError: false }
  meter.sent('request')
  for (let i = 0; i < 2; i++)
    for (const e of [event, start, end]) meter.observe(e, 'icons_list', false)
  await meter.finish('completed')
  assert.deepEqual(
    s.usage.map(e => e.kind),
    ['task', 'model', 'model', 'tool', 'task']
  )
})

test('failed tool cannot repeat identical invalid operations and budget is enforced before dispatch', async () => {
  const s = setup([
    search('开发'),
    tool('cap_1', { id: 'git' }),
    tool('cap_1', { id: 'git' }),
    tool('cap_1', { id: 'steam' }),
    answer('ok'),
  ])
  s.register('group.preview', '开发', async () => ({
    ok: false,
    reason: 'invalid',
    partial: { password: 'never' },
  }))
  let count = 0
  s.run.runtime.budget = (kind, id) => kind === 'model' || id === 'discover_tools' || ++count < 3
  await executePiAgent(s.run)
  assert.equal(s.calls.length, 1)
  assert.ok(s.events.some(e => e.reason === 'budget'))
  assert.doesNotMatch(JSON.stringify([s.trace, s.sent, s.events, s.usage]), /never/)
})

test('transport attempts, including retries, get independent IDs and missing fields', async () => {
  const s = setup([])
  const config = {
    provider: 'custom',
    model: 'demo',
    baseUrl: 'https://example.org',
    apiKey: 'mock',
    reasoningEffort: 'none',
    compatibleProtocol: 'chat',
  }
  let attempts = 0
  const connection = piConnection(config, async () => {
    attempts++
    return new Response('{"error":{"message":"retry"}}', {
      status: attempts === 1 ? 429 : 401,
      headers: { 'retry-after-ms': '1', 'content-type': 'application/json' },
    })
  })
  await assert.rejects(executePiAgent({ ...s.run, ...connection, config }))
  const models = s.usage.filter(e => e.kind === 'model')
  assert.equal(attempts, 2)
  assert.equal(new Set(models.map(e => e.requestId)).size, attempts)
  assert.deepEqual(
    models.map(e => e.status),
    ['running', 'failed', 'running', 'failed']
  )
  assert.equal(new Set(models.map(e => e.eventId)).size, 4)
  assert.ok(models.every(e => e.missing.length === 4))
})
