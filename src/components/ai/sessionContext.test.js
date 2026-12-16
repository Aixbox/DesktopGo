import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  createAiOrganizeSession,
  loadAiOrganizeSessions,
  saveAiOrganizeSessions,
} from '../../lib/aiOrganizeSessions.ts'
import { captureTurnContext, normalizeTurnContext } from '../../lib/aiTurnContext.ts'
import {
  accountUsage,
  compactSession,
  contextReadout,
  fitContext,
  historyMessages,
  initialUsage,
  sessionTurns,
  sessionUsage,
} from './agentContext.ts'
import { beginSessionRun, forkBefore } from './aiSessionRun.ts'

const model = { id: 'demo', contextWindow: 272000, maxTokens: 2048 }
const text = text => ({ type: 'text', text })
const tool = id => ({ type: 'toolCall', name: 'get_layout', id, arguments: { page: 1 } })
const result = (id, value) => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: 'get_layout',
  content: [text(value)],
  isError: false,
})
const answer = { status: 'success', content: 'done' }
const read = (session, live) => contextReadout(session, model.id, model.contextWindow, live).used
const report = (tokens, compactions = 0) => ({
  ...initialUsage(model),
  contextEstimated: false,
  contextTokens: tokens,
  totalTokens: tokens,
  requests: 1,
  compactions,
})
function add(session, tokens, patch = {}) {
  return beginSessionRun(session, 'next', false).update(
    { ...answer, ...patch },
    undefined,
    report(tokens)
  )
}

function storage(t) {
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
}

test('the same conversation cannot go from 7.2% to 6.4% without a compaction', async t => {
  storage(t)
  const session = add(createAiOrganizeSession(), 19584)
  const next = beginSessionRun(session, 'next', false)
  const live = initialUsage(model)
  assert.equal(read(next.running, live), 19584)
  assert.equal(read(next.running, report(17276)), 19584)
  const updated = next.update(answer, undefined, report(17276))
  assert.equal(read(updated), 19584)
  assert.equal(sessionUsage(updated).totalTokens, 36860)
  assert.equal(read(updated, report(21000)), 21000)
  assert.equal(read(updated, report(12000, 1)), 12000)
  const shrunk = beginSessionRun(updated, 'more', false).update(answer, undefined, report(12000, 1))
  const manual = compactSession(updated, 2)
  assert.equal(read(manual), undefined)
  const afterManual = add(manual, 13000)
  await saveAiOrganizeSessions([afterManual, { ...shrunk, id: 'automatic' }])
  const restored = await loadAiOrganizeSessions()
  assert.equal(read(restored.find(s => s.id === 'automatic')), 12000)
  assert.equal(read(restored.find(s => s.id === manual.id)), 13000)
  assert.equal(read(createAiOrganizeSession()), undefined)
})

test('reports within one tool loop keep the confirmed prefix through lower or missing values', () => {
  const usage = initialUsage(model)
  for (const input of [19500, 17000, 0]) {
    accountUsage(usage, {
      input,
      output: input ? 84 : 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    })
    assert.equal(usage.contextTokens, 19584)
  }
  assert.equal(usage.totalTokens, 36668)
  assert.equal(usage.requests, 3)
})

test('full parallel tool exchanges survive archiving, reopening and branching until compacted', async t => {
  storage(t)
  const large = 'grid'.repeat(2100) + 'last cell'
  const contextMessages = captureTurnContext([
    { role: 'user', content: 'start' },
    { role: 'assistant', content: [text('progress'), tool('a'), tool('b')] },
    { ...result('a', large), details: { local: 'omit' } },
    { ...result('b', 'missing'), isError: true },
    { role: 'assistant', content: [text('done')] },
  ])
  assert.ok(contextMessages)
  assert.doesNotMatch(JSON.stringify(contextMessages), /omit/)
  let session = add(createAiOrganizeSession(), 11000, { contextMessages })
  for (let i = 1; i <= 24; i++) session = add(session, 11000 + i)
  await saveAiOrganizeSessions([session])
  const [restored] = await loadAiOrganizeSessions()
  assert.equal(restored.archivedMessages.length, 2)
  const fork = forkBefore(restored, restored.messages[1].id)
  const messages = historyMessages(sessionTurns(fork), model)
  assert.deepEqual(
    messages.map(m => m.role),
    ['user', 'assistant', 'toolResult', 'toolResult', 'assistant']
  )
  assert.equal(messages[2].content[0].text, large)
  assert.equal(messages[3].isError, true)
  assert.equal(messages[4].content[0].text, 'done')
  const compact = compactSession(restored, 2)
  assert.equal(compact.archivedMessages[1].contextMessages.length, 0)
  assert.doesNotMatch(JSON.stringify(sessionTurns(compact)), /last cell/)
  assert.equal(read(restored), 11024)
})

test('legacy tool cards provide only complete pairs, and manual compaction can release a single large turn', () => {
  const record = {
    id: 'a',
    name: 'get_layout',
    argsText: '{}',
    resultText: 'saved data',
    state: 'success',
  }
  const session = add(createAiOrganizeSession(), 10000, {
    parts: [
      { type: 'tool', record },
      { type: 'tool', record: { ...record, id: 'b', argsText: '{' } },
    ],
  })
  const history = historyMessages(sessionTurns(session), model)
  assert.equal(history.length, 4)
  assert.equal(history[2].content[0].text, 'saved data')
  assert.equal(history[2].toolCallId, history[1].content[0].id)
  const smaller = compactSession(session, 2)
  assert.equal(read(smaller), undefined)
  assert.equal(historyMessages(sessionTurns(smaller), model).length, 2)
  assert.equal(smaller.messages[1].parts.length, 2)
  assert.equal(compactSession(smaller, 2), smaller)
  assert.equal(normalizeTurnContext([result('unknown', 'orphan')]), undefined)
  assert.equal(normalizeTurnContext([{ role: 'assistant', content: [tool('lost')] }]), undefined)
  assert.equal(normalizeTurnContext([{ role: 'system', content: [text('invalid')] }]), undefined)
})

test('auto compaction counts full conversation turns, never cutting through old tool calls', () => {
  const calls = [
    { role: 'assistant', content: [tool('a'), tool('b')] },
    result('a', 'x'.repeat(1000)),
    result('b', 'ok'),
    { role: 'assistant', content: [text('done')] },
  ]
  const earlier = add(createAiOrganizeSession(), 10000, { content: 'older'.repeat(4000) })
  const session = add(earlier, 11000, { contextMessages: calls })
  const run = beginSessionRun(session, 'latest', false)
  const request = historyMessages(run.messages, model)
  const fit = fitContext(request, { ...model, contextWindow: 6000 })
  assert.equal(fit.compacted, true)
  assert.equal(fit.retainedHistory, 2)
  assert.deepEqual(
    fit.messages.slice(-6).map(m => m.role),
    ['user', 'assistant', 'toolResult', 'toolResult', 'assistant', 'user']
  )
  run.onCompactHistory(fit.retainedHistory)
  const final = run.update(answer, undefined, report(2500, 1))
  assert.equal(sessionTurns(final).length, 4)
  assert.equal(
    historyMessages(sessionTurns(final), model).filter(m => m.role === 'toolResult').length,
    2
  )
  assert.equal(read(final), 2500)
})
