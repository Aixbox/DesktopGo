import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { sseUsage, meteredFetch } from './sseUsage.ts'
import { createMeter } from './events.ts'
import { runPi } from '../piRuntime.ts'

const bytes = text => new TextEncoder().encode(text)
const frame = data => `data: ${JSON.stringify(data)}\r\n\r\n`
const config = {
  provider: 'custom',
  compatibleProtocol: 'chat',
  model: 'demo',
  baseUrl: 'https://example.org',
  apiKey: 'mock',
  reasoningEffort: 'none',
}

test('Chat, Responses and Anthropic preserve explicit zeros and snapshots across UTF-8, CRLF and multi-line SSE boundaries', () => {
  const cases = [
    [
      'openai-completions',
      [
        {
          choices: [
            {
              delta: { content: '中文' },
              usage: { prompt_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } },
            },
          ],
        },
        { usage: { completion_tokens: 0, prompt_cache_hit_tokens: 0 } },
      ],
      { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    ],
    [
      'openai-responses',
      [
        {
          response: {
            usage: {
              input_tokens: 200,
              input_tokens_details: { cached_tokens: 80, cache_write_tokens: 5 },
            },
          },
        },
        { response: { usage: { output_tokens: 20 } } },
      ],
      { inputTokens: 200, outputTokens: 20, cachedTokens: 80, cacheWriteTokens: 5 },
    ],
    [
      'anthropic-messages',
      [
        {
          type: 'message_start',
          message: { usage: { input_tokens: 20, cache_read_input_tokens: 0, output_tokens: 1 } },
        },
        { type: 'message_delta', usage: { cache_creation_input_tokens: 12, output_tokens: 30 } },
      ],
      { inputTokens: 32, outputTokens: 30, cachedTokens: 0, cacheWriteTokens: 12 },
    ],
  ]
  for (const [api, events, expected] of cases) {
    const snapshots = []
    const feed = sseUsage(api, data => snapshots.push(data))
    const stream =
      events
        .map(event => frame(event).replace('data: {', 'event: update\r\ndata: {\r\ndata: '))
        .join('') +
      frame(events.at(-1)) +
      'data: [DONE]\n\n'
    for (const byte of bytes(stream)) feed(Uint8Array.of(byte))
    assert.deepEqual(snapshots.at(-1), expected)
    assert.equal(snapshots.length, 3)
  }
})

test('oversized, interrupted and malformed events do not contribute; reader resumes at the next frame', () => {
  const snapshots = []
  const feed = sseUsage('openai-completions', snapshot => snapshots.push(snapshot))
  feed(
    bytes('data: ' + 'x'.repeat(1024 * 1024) + '\n' + frame({ usage: { completion_tokens: 500 } }))
  )
  feed(bytes('data: {nope}\n\n'))
  feed(
    bytes(
      frame({
        usage: {
          prompt_tokens: 0,
          completion_tokens: -1,
          cached_tokens: '3',
          cache_write_tokens: 1.2,
        },
      })
    )
  )
  feed(bytes('data: {"usage":{"completion_tokens":5}}\n'))
  assert.deepEqual(snapshots, [{ inputTokens: 0 }])
})

test('a retry starts with empty counters, ignores late frames, and delivered bytes are unchanged', async () => {
  const events = []
  const meter = createMeter({ onUsage: e => events.push(e) }, 't', 's', 'custom', 'demo')
  const first = meter.sent('first')
  first({ inputTokens: 10 })
  const payload = bytes(frame({ usage: { completion_tokens: 0 }, text: 'not a counter' }))
  const transport = meteredFetch(
    async () =>
      new Response(payload, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }),
    'openai-completions',
    meter.sent
  )
  const response = await transport('https://example.org')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), payload)
  first({ inputTokens: 900 })
  await meter.finish('completed')
  const models = events.filter(e => e.kind === 'model')
  assert.deepEqual(
    models.map(e => e.reported),
    [{}, { inputTokens: 10 }, {}, { outputTokens: 0 }]
  )
  assert.deepEqual(
    models.map(e => e.status),
    ['running', 'failed', 'running', 'completed']
  )
  assert.doesNotMatch(JSON.stringify(events), /not a counter/)
})

for (const status of ['cancelled', 'failed'])
  test(`P0-22 native transport keeps only reported fields before ${status}`, async t => {
    globalThis.window = Object.assign(new EventTarget(), { crypto: globalThis.crypto })
    t.after(() => {
      clearMocks()
      delete globalThis.window
    })
    const events = []
    const controller = new AbortController()
    let actual
    mockIPC(async (command, { requestId, channel }) => {
      if (command === 'ai_cancel') return
      assert.equal(command, 'pi_stream')
      actual = requestId
      channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
      const data = bytes(
        frame({
          choices: [],
          usage: { prompt_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } },
          extra: 'private body',
        })
      )
      for (let i = 0; i < data.length; i += 3)
        channel.onmessage({ kind: 'data', bytes: data.slice(i, i + 3) })
      await Promise.resolve()
      if (status === 'cancelled') controller.abort(new Error('private cancellation'))
      else throw new Error('private failure')
    })
    await assert.rejects(
      runPi(
        {
          config,
          requestId: 'r',
          messages: [{ role: 'user', content: 'hello' }],
          onUsage: e => events.push(e),
        },
        controller
      )
    )
    const models = events.filter(e => e.kind === 'model')
    assert.deepEqual(
      models.map(e => e.status),
      ['running', status]
    )
    assert.deepEqual(
      models.map(e => e.requestId),
      [actual, actual]
    )
    assert.deepEqual(models[1].reported, { inputTokens: 0, cachedTokens: 0 })
    assert.deepEqual(models[1].missing, ['outputTokens', 'cacheWriteTokens'])
    assert.doesNotMatch(JSON.stringify(events), /private|hello/)
  })
