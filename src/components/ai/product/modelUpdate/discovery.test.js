import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createModels,
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { fakeHost } from '../../contracts/tests/fixtures.ts'
import { executePiAgent } from '../../piAgent.ts'
import { createPiHost } from '../../piRuntime.ts'
import { normalizeAiConfig } from '../../../../lib/aiConfigStore.ts'
import { registerModelUpdateCapabilities } from './service.ts'

test('OPS-02 real W01 discovery and public result reach the next model turn without config secrets', async () => {
  const fixture = fakeHost()
  const context = fixture.request.context
  context.scope = {
    allowedIds: ['desktopgo.model', 'desktopgo.update'],
    operations: ['product.models', 'product.installUpdate', 'product.switchModel'],
    protectedIds: [],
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
  registerModelUpdateCapabilities(host.registry, authority, {
    load: async () =>
      normalizeAiConfig({
        enabled: true,
        model: 'first',
        modelOptions: ['second'],
        apiKey: 'private-key',
        baseUrl: 'https://example.invalid',
        customPrompt: 'private-prompt',
        limits: { second: { contextWindow: 12000, maxTokens: 2300 } },
      }),
  })
  const provider = fauxProvider()
  const models = createModels()
  models.setProvider(provider.provider)
  const tool = (name, args) => answer([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  provider.setResponses([
    tool('discover_tools', { query: '模型能力' }),
    tool('cap_1', {}),
    tool('discover_tools', { query: '安装更新' }),
    answer('ok'),
  ])
  const sent = []
  await executePiAgent({
    runtime: host.bind(context),
    requestId: 'r',
    sessionId: 's',
    config: { model: 'demo', reasoningEffort: 'none', apiKey: 'local-only' },
    model: provider.getModel(),
    signal: new AbortController().signal,
    messages: [{ role: 'user', content: '模型能力' }],
    snapshot: { scope: 'paged', icons: [], version: 'v1', dock: [] },
    emit: () => {},
    streamFn(model, ctx, options) {
      sent.push(structuredClone(ctx.messages))
      return models.streamSimple(model, ctx, options)
    },
  })
  assert.match(JSON.stringify(sent[1]), /product\.models/)
  const result = sent[2].findLast(m => m.role === 'toolResult')
  assert.equal(result.toolName, 'cap_1')
  assert.match(JSON.stringify(result), /outputLimit.{1,6}2300/)
  assert.doesNotMatch(
    JSON.stringify(sent),
    /private-key|example\.invalid|private-prompt|local-only|maxTokens|product\.installUpdate|product\.switchModel/
  )
})
