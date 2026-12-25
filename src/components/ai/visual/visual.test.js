import test from 'node:test'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import assert from 'node:assert/strict'
import { measureWallpaper, suggestTheme } from './palette.ts'
import { createReview, selectWallpaper } from './review.ts'
import { reportedUsage } from './usage.ts'
import { requestAccent, visionRecipient } from './vision.ts'

const config = {
  enabled: true,
  provider: 'openai',
  compatibleProtocol: 'chat-completions',
  model: 'gpt-4o-mini',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'synthetic',
  customPrompt: 'private chat prompt',
  reasoningEffort: 'none',
  limits: {},
  modelMetadata: {},
}
const selection = Object.freeze({
  launchpadBackgroundImage: 'data:image/png;base64,QUJD',
  launchpadBackgroundSource: 'custom',
  themeMode: 'system',
  launchpadLabelTone: 'black',
  selectedForegroundTone: 'white',
  themeAccentColor: '#123456',
  launchpadBackgroundOverlay: 11,
})
const controller = () => new AbortController()
const context = () => ({ revision: 3, signal: controller().signal, isCurrent: () => true })
const numeric = (...tones) => Uint8ClampedArray.from(tones.flatMap(t => [t, t, t, 255]))

test('VIS-01: higher low-end contrast determines the theme and only changed keys enter a draft', () => {
  for (const [tone, mode, label] of [
    [10, 'dark', 'white'],
    [240, 'light', 'black'],
  ]) {
    const metrics = measureWallpaper(numeric(tone, tone, tone), 11)
    const result = suggestTheme(metrics, selection)
    assert.equal(result.values.themeMode, mode)
    assert.equal(result.values.launchpadLabelTone, label)
    assert.equal(result.before.themeMode, 'system')
    assert.equal(result.lowContrast, false)
    assert.equal(result.source, 'local')
    assert.deepEqual(suggestTheme(metrics, result.values).after, {})
    assert.equal(JSON.stringify(result).includes('base64'), false)
  }
  const mixed = measureWallpaper(numeric(0, 255), 0)
  assert.equal(mixed.brightness, 0.5)
  assert.equal(suggestTheme(mixed, selection).lowContrast, true)
  assert.equal(suggestTheme(mixed, selection, '#bad; run').source, 'local')
  assert.equal(measureWallpaper(numeric(0), 101), null)
  assert.equal(measureWallpaper(new Uint8ClampedArray(4), 0), null)
  assert.equal(measureWallpaper(new Uint8ClampedArray(0), 0), null)
})

// No files or decoded images: record state changes at the browser API boundary.
function browser(t, fail = false) {
  const events = []
  globalThis.Image = class {
    naturalWidth = 1024
    naturalHeight = 768
    set src(value) {
      events.push(value)
    }
    async decode() {
      if (fail) throw Error('private content')
    }
  }
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage() {}, getImageData: () => ({ data: numeric(20, 20, 20) }) }),
      toDataURL() {
        events.push([this.width, this.height])
        return 'data:image/jpeg;base64,REVG'
      },
    }),
  }
  t.after(() => {
    delete globalThis.Image
    delete globalThis.document
  })
  return events
}

test('SAFE-02: paths, network, spoofed builtins, malformed or oversized data never reach the decoder', async t => {
  const events = browser(t)
  for (const image of [
    'C:/private.png',
    'file:///private.png',
    'https://example.invalid/image',
    '//example.invalid/a',
    '/wallpapers/cloud.png',
    'data:image/svg+xml;base64,QUJD',
    'data:image/png;base64,../../',
    'data:image/jpeg;base64,' + 'A'.repeat(1600000),
  ]) {
    const review = createReview(
      { ...selection, launchpadBackgroundImage: image },
      context(),
      config
    )
    assert.equal(await review.analyze(controller().signal), null)
  }
  assert.deepEqual(events, [])
  const builtin = createReview(
    {
      ...selection,
      launchpadBackgroundImage: '/wallpapers/cloud.png',
      launchpadBackgroundSource: 'builtin:sunny-clouds',
    },
    context()
  )
  assert.ok(await builtin.analyze(controller().signal))
})

test('failed decoding returns no claimed analysis', async t => {
  browser(t, true)
  assert.equal(await createReview(selection, context(), config).analyze(controller().signal), null)
})

test('SAFE-02: chat permission alone, denied, unsupported, changed revision and stopped produce no thumbnail or transport', async t => {
  const events = browser(t)
  let calls = 0
  for (const reason of ['chat', 'denied', 'unsupported', 'changed', 'stopped']) {
    const stop = controller()
    let current = true
    const review = createReview(
      selection,
      { ...context(), isCurrent: () => current },
      reason === 'unsupported' ? { ...config, model: 'unknown' } : config,
      async () => {
        calls++
      }
    )
    const local = await review.analyze(stop.signal)
    assert.equal(local.local.source, 'local')
    if (reason === 'chat') continue
    if (reason === 'denied') local.revoke()
    if (reason === 'changed') current = false
    if (reason === 'stopped') stop.abort()
    assert.equal(await local.confirmOnce(), null)
  }
  assert.equal(calls, 0)
  assert.equal(events.some(Array.isArray), false)
  for (const invalid of [
    { enabled: false },
    { provider: 'custom' },
    { baseUrl: 'https://api.openai.com@invalid.example/v1' },
    { model: '__proto__' },
    { apiKey: '' },
  ])
    assert.equal(visionRecipient({ ...config, ...invalid }), null)
})

test('one object, one grant: concurrent duplicates blocked, cancellation drops late results', async t => {
  const events = browser(t)
  let finish, signal
  const review = createReview(selection, context(), config, async (_, data, abort) => {
    signal = abort
    assert.equal(data, 'REVG')
    return new Promise(resolve => {
      finish = resolve
    })
  })
  assert.deepEqual(review.recipient, { origin: 'https://api.openai.com', model: 'gpt-4o-mini' })
  const local = await review.analyze(controller().signal)
  const pending = local.confirmOnce()
  assert.equal(await local.confirmOnce(), null)
  local.revoke()
  assert.ok(signal.aborted)
  finish('#123456')
  assert.equal(await pending, null)
  assert.deepEqual(events, [selection.launchpadBackgroundImage, [256, 192]])
})

test('vision only suggests accent; errors and instructions leave local output intact', async t => {
  browser(t)
  for (const reply of ['#123456', 'write settings', null]) {
    const local = await createReview(selection, context(), config, async () => {
      if (!reply) throw Error('private text')
      return reply
    }).analyze(controller().signal)
    const suggestion = await local.confirmOnce()
    if (reply === '#123456') {
      assert.equal(suggestion.source, 'vision')
      assert.equal(suggestion.values.themeAccentColor, reply)
      assert.equal(suggestion.values.themeMode, local.local.values.themeMode)
    } else assert.equal(suggestion, null)
    assert.equal(local.local.source, 'local')
  }
})

function bridge(t, handle) {
  globalThis.window = { crypto: globalThis.crypto }
  mockIPC(handle)
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
}

test('Pi wire: single synthetic thumbnail, no chat history, no tools or raw settings', async t => {
  const sent = []
  bridge(t, (command, { request, channel }) => {
    assert.equal(command, 'pi_stream')
    sent.push(JSON.parse(request.body))
    const part = {
      id: 'test',
      object: 'chat.completion.chunk',
      created: 1,
      model: config.model,
      choices: [
        { index: 0, delta: { role: 'assistant', content: '#123456' }, finish_reason: 'stop' },
      ],
    }
    channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
    setImmediate(() => {
      channel.onmessage({
        kind: 'data',
        bytes: new TextEncoder().encode(`data: ${JSON.stringify(part)}\n\ndata: [DONE]\n\n`),
      })
      channel.onmessage({ kind: 'end' })
    })
  })
  const accent = await requestAccent(config, 'REVG', controller().signal, () => true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].messages.length, 1)
  assert.equal(sent[0].tools, undefined)
  assert.match(JSON.stringify(sent), /data:image\/jpeg;base64,REVG/)
  assert.doesNotMatch(JSON.stringify(sent), /private chat prompt|QUJD|synthetic/)
  assert.equal(accent, '#123456')
})

test('Pi wire: failed provider never replays a grant and cancels its native request', async t => {
  const events = []
  bridge(t, (command, { channel, requestId }) => {
    events.push([command, requestId])
    if (command === 'pi_stream')
      channel.onmessage({ kind: 'head', status: 503, mime: 'text/event-stream' })
  })
  assert.equal(await requestAccent(config, 'REVG', controller().signal, () => true), null)
  assert.deepEqual(
    events.map(([name]) => name),
    ['pi_stream', 'ai_cancel']
  )
  assert.equal(events[0][1], events[1][1])
})

const sse = data => new TextEncoder().encode(`data: ${JSON.stringify(data)}\r\n\r\n`)
const fields = ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens']

test('USG-01: declining the selected image never counts as a model request', async t => {
  browser(t)
  const seen = []
  bridge(t, command => seen.push(command))
  const review = selectWallpaper(
    selection,
    { ...context(), onUsage: event => seen.push(event) },
    config
  )
  const local = await review.analyze(controller().signal)
  local.revoke()
  assert.equal(await local.confirmOnce(), null)
  assert.deepEqual(seen, [])
})

for (const outcome of ['completed', 'missing', 'cancelled', 'failed']) {
  test(`USG-03/06: ${outcome} emits one redacted lifecycle at actual IPC, even with broken listeners`, async t => {
    browser(t)
    const sent = [],
      usage = []
    const review = selectWallpaper(
      selection,
      {
        ...context(),
        onUsage: event => {
          usage.push(event)
          if (event.status === 'running') throw Error('observer failure')
          return Promise.reject(Error('observer rejection'))
        },
      },
      config
    )
    const local = await review.analyze(controller().signal)
    bridge(t, (command, { channel, requestId }) => {
      if (command !== 'pi_stream') return
      sent.push(requestId)
      channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
      const part = {
        id: 'sensitive-id',
        model: config.model,
        choices: [
          { index: 0, delta: { role: 'assistant', content: '#123456' }, finish_reason: 'stop' },
        ],
      }
      if (outcome === 'completed')
        part.usage = {
          prompt_tokens: 30,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 0 },
        }
      if (outcome === 'cancelled' || outcome === 'failed') part.usage = { prompt_tokens: 18 }
      const bytes = sse(part)
      channel.onmessage({ kind: 'data', bytes: bytes.slice(0, 27) })
      channel.onmessage({ kind: 'data', bytes: bytes.slice(27) })
      if (outcome === 'failed') throw Error('private error text')
      setImmediate(() => {
        if (outcome === 'cancelled') local.revoke()
        channel.onmessage({ kind: 'end' })
      })
    })
    assert.deepEqual(usage, [])
    const result = await local.confirmOnce()
    assert.equal(sent.length, 1)
    const status = outcome === 'missing' ? 'completed' : outcome
    assert.equal(Boolean(result), status === 'completed')
    assert.deepEqual(
      usage.map(event => event.status),
      ['running', status]
    )
    const [start, end] = usage
    assert.deepEqual(start.missing, fields)
    assert.deepEqual(start.reported, {})
    assert.equal(start.startedAt, end.startedAt)
    assert.notEqual(start.eventId, end.eventId)
    for (const event of usage) {
      assert.equal(event.kind, 'model')
      assert.equal(event.requestId, sent[0])
      assert.equal(event.provider, 'openai')
      assert.equal(event.model, config.model)
      assert.ok(event.occurredAt >= event.startedAt)
    }
    assert.doesNotMatch(
      JSON.stringify(usage),
      /REVG|QUJD|sensitive-id|synthetic|image|private|#123456|https|api.openai.com/
    )
    const expected =
      outcome === 'completed'
        ? { inputTokens: 30, outputTokens: 5, cachedTokens: 4, cacheWriteTokens: 0 }
        : outcome === 'missing'
          ? {}
          : { inputTokens: 18 }
    assert.deepEqual(end.reported, expected)
    assert.deepEqual(
      end.missing,
      fields.filter(key => !(key in expected))
    )
  })
}

test('Responses includes cache in input; Anthropic separates it and sends cumulative deltas', () => {
  assert.deepEqual(
    reportedUsage(
      [
        sse({
          response: {
            usage: {
              input_tokens: 20,
              output_tokens: 0,
              input_tokens_details: { cached_tokens: 6 },
            },
          },
        }),
      ],
      false
    ),
    { inputTokens: 20, outputTokens: 0, cachedTokens: 6 }
  )
  assert.deepEqual(
    reportedUsage(
      [
        sse({
          message: {
            usage: {
              input_tokens: 20,
              cache_read_input_tokens: 6,
              cache_creation_input_tokens: 2,
              output_tokens: 1,
            },
          },
        }),
        sse({ usage: { output_tokens: 9 } }),
        sse({ usage: { output_tokens: 9 } }),
      ],
      true
    ),
    { inputTokens: 28, outputTokens: 9, cachedTokens: 6, cacheWriteTokens: 2 }
  )
  assert.deepEqual(
    reportedUsage([sse({ usage: { prompt_tokens: -1, completion_tokens: '7' } })], false),
    {}
  )
})
