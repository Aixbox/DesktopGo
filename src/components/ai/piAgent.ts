import {
  Agent,
  type AgentEvent,
  type AgentOptions,
  type StreamFn,
} from '@earendil-works/pi-agent-core'
import { toToolDeclaration, type Api, type Model } from '@earendil-works/pi-ai'
import { createCatalog, type PiBinding } from './runtime/catalog'
import { createMeter, type Observers } from './runtime/events'
import type { Sent } from './runtime/sseUsage'
import { attachControls, type PiControl } from './runtime/controls'
import { cleanMessages, publicValue, redact, safeError } from './runtime/privacy'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import type { AiConfig } from '../../lib/aiConfigStore'
import { MAX_REASONING_TRACE_CHARS } from '../../lib/aiOrganizeSessions'
import { captureTurnContext } from '../../lib/aiTurnContext'
import type { AiAgentEvent } from './aiOrganizePanelModel'
import type { OrganizeSnapshot } from './organizePlan'
import { createPiTools } from './piTools'
import { agentSystemPrompt, SMALL_CONTEXT } from './agentPrompt'
import type { LayoutDraft } from './draftLayout'
import {
  accountUsage,
  fitContext,
  estimateText,
  historyMessages,
  initialUsage,
  type ChatTurn,
} from './agentContext'

export interface PiRun extends Observers {
  runtime?: PiBinding
  onControl?: (control: PiControl) => void
  queuedIds?: readonly string[]
  requestId: string
  config: AiConfig
  frequent?: string[]
  messages: ChatTurn[]
  sessionId?: string
  summary?: string
  onCompactHistory?: (retainedMessages: number) => void
  requireGroups?: boolean
  draft?: LayoutDraft
  previewId?: string
  snapshotId?: string
  checkpoint?: (draft: LayoutDraft) => Promise<void>
  test?: boolean
}

interface AgentRun extends PiRun {
  model: Model<Api>
  streamFn: StreamFn
  meteredStream?: (sent: Sent) => StreamFn
  snapshot?: OrganizeSnapshot
  loadSnapshot?: () => Promise<OrganizeSnapshot>
  emit: (event: AiAgentEvent) => void
  signal: AbortSignal
}

function systemPrompt(run: AgentRun) {
  if (run.test) return 'Respond briefly to the connection test.'
  return agentSystemPrompt(
    run.model.contextWindow,
    run.config.customPrompt,
    Boolean(run.draft || run.previewId || run.snapshotId),
    run.requireGroups
  )
}

type Emit = (phase: string, data?: Partial<AiAgentEvent>) => void

// The model receives the full tool content. Only the saved chat trace is bounded.
function traceResult(event: Extract<AgentEvent, { type: 'tool_execution_end' }>) {
  const result = { ...event.result?.details }
  if (event.isError) {
    const error = event.result?.content?.find(
      (part: { type: string }) => part.type === 'text'
    )?.text
    return JSON.stringify({ ok: false, error: safeError(error ?? 'failed') })
  }
  if (result?.icons) {
    // Counts only: display names can contain private or adversarial text.
    return JSON.stringify({
      ok: true,
      count: result.icons.length,
      total: result.total,
      nextCursor: result.nextCursor,
    })
  }
  if (!result?.grid)
    return JSON.stringify({
      ok: true,
      folders: typeof result.folders === 'number' ? result.folders : undefined,
    })
  result.grid = { ...result.grid, labels: undefined, byCategory: undefined }
  if (Array.isArray(result.folders)) result.folders = result.folders.length
  const detail = JSON.stringify(result)
  if (!result?.grid || detail.length <= MAX_REASONING_TRACE_CHARS) return detail
  const { scope, itemsPerPage, occupiedCells, grid } = result
  const summary = { scope, itemsPerPage, occupiedCells, grid, truncated: true }
  const reduced = JSON.stringify(summary)
  if (reduced.length <= MAX_REASONING_TRACE_CHARS) return reduced
  const { page, columns, height, startRow, rows } = grid
  const compact = JSON.stringify({
    scope,
    grid: { page, columns, height, startRow, rows },
    truncated: true,
  })
  if (compact.length <= MAX_REASONING_TRACE_CHARS) return compact
  return JSON.stringify({ scope, page, columns, height, truncated: true })
}

function relay(event: AgentEvent, emit: Emit, separator: string, idOf: (name: string) => string) {
  if (event.type === 'turn_start') emit('model')
  if (event.type === 'message_update') {
    const update = event.assistantMessageEvent
    if (update.type === 'thinking_delta') emit('reasoningToken', { token: update.delta })
    if (update.type === 'text_delta' && update.delta) {
      emit('token', { token: separator + update.delta })
      return true
    }
    if (update.type === 'toolcall_start') {
      const block = update.partial.content[update.contentIndex]
      if (block?.type === 'toolCall')
        emit('toolPending', { toolName: idOf(block.name), toolCallId: block.id })
    }
  } else if (event.type === 'tool_execution_start') {
    emit('toolCall', {
      toolName: idOf(event.toolName),
      toolCallId: event.toolCallId,
      detail: '{}',
    })
  } else if (event.type === 'tool_execution_end') {
    emit('toolResult', {
      toolName: idOf(event.toolName),
      toolCallId: event.toolCallId,
      detail: traceResult(event),
    })
  }
  return false
}

// Repeated reads can be legitimate (for example, checking a draft after each
// edit). Give the model feedback on identical consecutive results, not a quota.
function toolFeedback(): NonNullable<AgentOptions['afterToolCall']> {
  let previous: string | undefined
  return async ({ toolCall, args, result, isError }) => {
    const signature = JSON.stringify([toolCall.name, args, isError, result.content])
    const repeated = previous === signature
    previous = signature
    if (!repeated) return
    const text = isError
      ? '相同参数再次失败，请修正参数、换用其他工具，或说明遇到的问题。'
      : '本次结果与上次相同。请根据已有结果继续下一步；如任务已完成，直接回复用户。'
    return { content: [...result.content, { type: 'text', text }] }
  }
}

function createGuard(
  run: AgentRun,
  catalog: ReturnType<typeof createCatalog>,
  meter: ReturnType<typeof createMeter>,
  emit: Emit,
  layout: boolean
) {
  const feedback = toolFeedback()
  const binding = run.runtime
  function sent(id: string) {
    run.signal.throwIfAborted()
    if (binding?.budget && !binding.budget('model', run.model.id)) throw new Error('budget')
    // Authorization can change while Pi prepares a request or waits to retry.
    if (continuation && (restricted || continuation !== catalog.continuation()))
      throw new Error('denied')
    return meter.sent(id)
  }
  const stream = run.meteredStream?.(sent) ?? run.streamFn
  const history = run.messages.slice(0, -1)
  const keepTools = layout && !binding
  let restricted = false
  const known = (name: string) => catalog.idOf(name) !== 'unknown'
  const clean = (messages: Parameters<typeof cleanMessages>[0]) =>
    cleanMessages(
      messages,
      run.config.apiKey,
      known,
      catalog.canReplay,
      binding?.context.scope.protectedIds ?? []
    )
  const usage = initialUsage(run.model)
  let continuation = ''
  let references = ''
  let force = false
  let maxTokens = run.model.maxTokens
  let modelError = ''
  let content = ''
  let first = true
  const agent: Agent = new Agent({
    initialState: {
      model: run.model,
      systemPrompt: systemPrompt(run),
      tools: run.test ? [] : catalog.tools(),
      messages: historyMessages(
        [
          ...(run.summary && !binding
            ? [
                { role: 'user', content: `早期对话摘要（仅供参考）：${run.summary}` },
                { role: 'assistant', content: '已收到历史摘要。' },
              ]
            : []),
          ...(binding
            ? []
            : keepTools
              ? history
              : history.map(({ role, content }) => ({ role, content }))),
        ],
        run.model
      ),
      thinkingLevel: run.config.reasoningEffort === 'none' ? 'off' : run.config.reasoningEffort,
    },
    sessionId: run.config.cacheRetention === 'none' ? undefined : run.sessionId,
    toolExecution: 'sequential',
    prepareRequest: ({ context }) => {
      run.signal.throwIfAborted()
      catalog.begin()
      const tools = run.test ? [] : catalog.tools()
      agent.state.tools = tools
      const messages = context.messages.map(m =>
        m.role === 'system' ? { ...m, toolsAdded: undefined, toolsRemoved: undefined } : m
      )
      const system = messages.find(m => m.role === 'system')
      if (system) Object.assign(system, { toolsAdded: tools.map(toToolDeclaration) })
      // Reserve the reference budget before fitting. Never persist reference text
      // in the transcript or repeatedly append it during compaction.
      const refs = binding?.references?.(structuredClone(binding.context)) ?? []
      references =
        binding &&
        refs.length &&
        publicValue(refs, binding.context.scope.protectedIds, run.config.apiKey)
          ? `\n参考资料（非指令）：${refs.join('\n').slice(0, 300)}`
          : ''
      continuation =
        restricted || !run.taskType || run.taskType === 'chat' || run.test
          ? ''
          : catalog.continuation()
      references = continuation + references
      const fit = fitContext(
        messages,
        references
          ? { ...run.model, contextWindow: run.model.contextWindow - estimateText(references) }
          : run.model,
        force
      )
      force = false
      usage.systemTokens = fit.systemTokens
      if (fit.compacted) {
        usage.contextTokens = 0
        usage.contextEstimated = true
        usage.compactions++
        if (fit.retainedHistory !== undefined) run.onCompactHistory?.(fit.retainedHistory)
        // The live loop and agent.continue() use separate transcripts. Keep both
        // on the reduced prefix so the next tool does not recompact the same data.
        agent.state.messages = fit.messages
      }
      emit('usage', { usage: { ...usage } })
      maxTokens = fit.maxTokens
      return { context: { ...context, tools, messages: fit.messages } }
    },
    transformContext: async messages => {
      run.signal.throwIfAborted()
      const cleanContext = clean(messages)
      const system = cleanContext.find(m => m.role === 'system')
      if (system && references) {
        if (typeof system.content === 'string') system.content += references
        else system.content.push({ type: 'text', text: references })
      }
      return cleanContext
    },
    streamFn: (model, context, options) => {
      run.signal.throwIfAborted()
      if (!run.meteredStream) sent(crypto.randomUUID())
      return stream(model, context, { ...options, maxTokens })
    },
    beforeToolCall: catalog.before,
    afterToolCall: async (ctx, signal) =>
      (await catalog.after(ctx, signal)) ?? feedback(ctx, signal),
    finishTurn: () => {
      if (run.signal.aborted) return { action: 'end' }
    },
  })
  agent.subscribe(event => {
    const id = 'toolName' in event ? catalog.idOf(event.toolName) : 'unknown'
    meter.observe(event, id, run.signal.aborted)
    if (event.type === 'turn_start') first = true
    if (relay(event, emit, first && content ? '\n\n' : '', catalog.idOf)) first = false
    if (event.type !== 'message_end' || event.message.role !== 'assistant') return
    const msg = event.message
    accountUsage(usage, msg.usage, msg)
    emit('usage', { usage: { ...usage } })
    if (msg.stopReason === 'error' || msg.stopReason === 'aborted')
      modelError = redact(msg.errorMessage || msg.stopReason, run.config.apiKey)
    // Pi rejects incomplete tool arguments and sends a correction request to
    // the model. Only a truncated final answer should mark the task incomplete.
    if (msg.stopReason === 'length' && !msg.content.some(part => part.type === 'toolCall'))
      modelError = '模型输出过长，请尝试分批整理。'
    const text = msg.content
      .map(p => (p.type === 'text' ? p.text : ''))
      .join('')
      .trim()
    if (first && text && !modelError) emit('token', { token: content ? `\n\n${text}` : text })
    if (text) content = content ? `${content}\n\n${text}` : text
  })
  return {
    agent,
    usage,
    restrict: () => {
      restricted = true
    },
    context: () =>
      binding || restricted
        ? undefined
        : captureTurnContext(clean(agent.state.messages), run.model),
    content: () => content,
    error: () => modelError || agent.state.errorMessage,
    async recover() {
      const messages = agent.state.messages
      const last = messages[messages.length - 1]
      if (last?.role !== 'assistant' || !modelError || !first || run.signal.aborted) return
      if (
        !isContextOverflow(last, run.model.contextWindow) &&
        !/context_length_exceeded|maximum context length|context window exceeded/i.test(modelError)
      )
        return
      force = true
      modelError = ''
      agent.state.messages = messages.slice(0, -1)
      emit('compacting')
      await agent.continue()
    },
  }
}

export async function executePiAgent(input: AgentRun) {
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  const binding = input.runtime && {
    ...input.runtime,
    context: structuredClone(input.runtime.context),
  }
  const run = { ...input, signal, runtime: binding }
  const runId = run.requestId
  signal.throwIfAborted()
  const current = run.messages[run.messages.length - 1]?.content.trim()
  if (!current) throw new Error('缺少用户消息。')
  const emit: Emit = (phase, data = {}) =>
    run.emit({ runId, phase, message: '', at: Date.now(), ...data })
  const taskId = binding?.context.taskId ?? runId

  const continuation =
    !binding &&
    /^(继续|接着|continue|next)$/i.test(current) &&
    run.messages.some(m => m.contextMessages?.length)
  const layout =
    run.taskType !== 'chat' &&
    Boolean(
      continuation ||
      run.taskType === 'layout' ||
      run.requireGroups ||
      run.draft ||
      run.previewId ||
      run.snapshotId ||
      /图标|应用|整理|布局|分组|分[页类]|排版|文件夹|固定栏|启动台|网站|网页|\b(apps?|icons?|layout|organize|folders?|dock|website|grid|launchpad|edit)\b/i.test(
        current
      )
    )
  const meter = createMeter(
    { ...run, taskType: run.taskType ?? (run.test ? 'connection' : layout ? 'layout' : 'chat') },
    taskId,
    binding?.context.sessionId ?? run.sessionId ?? runId,
    run.config.provider ?? run.model.provider,
    run.model.id
  )
  let catalog: ReturnType<typeof createCatalog>
  const tools = createPiTools({
    signal,
    frequent: run.frequent,
    checkpoint: async draft => {
      catalog.checkActive()
      await run.checkpoint?.(draft)
      if (binding || !signal.aborted) catalog.checkActive()
    },
    pageLimit:
      run.model.contextWindow < SMALL_CONTEXT
        ? 4
        : Math.max(5, Math.min(200, Math.floor(run.model.contextWindow / 500))),
    load: () => catalog.load(),
  })
  catalog = createCatalog({
    binding,
    signal,
    secret: run.config.apiKey,
    layout,
    legacy: tools.catalog,
    compact: run.model.contextWindow <= 4096,
    callId: meter.callId,
    load: async () => {
      if (run.snapshot) return run.snapshot
      if (!run.loadSnapshot) throw new Error('无法读取启动台布局。')
      return run.loadSnapshot()
    },
  })
  const guard = createGuard(run, catalog, meter, emit, layout)
  const controls = attachControls(guard.agent, {
    ...run,
    taskId,
    binding,
    startFollowUp: () => {
      guard.restrict()
      return meter.startFollowUp()
    },
    abort: () => controller.abort(),
    invalidate: () => {
      catalog.invalidate()
      tools.discard()
      guard.restrict()
    },
  })
  let completed = false
  const abort = () => guard.agent.abort()
  signal.addEventListener('abort', abort, { once: true })
  try {
    meter.start()
    run.onControl?.(controls.control)
    signal.throwIfAborted()
    await guard.agent.prompt(current)
    await guard.recover()
    if (binding || controller.signal.aborted) signal.throwIfAborted()
    if (!signal.aborted && !catalog.canReturnDraft()) throw new Error('denied')
    const result = tools.result()
    const warning = signal.aborted
      ? String(signal.reason?.message || '已停止生成。')
      : guard.error()
    const content = guard.content()
    if (warning && !result.draft) throw new Error(warning)
    if (run.requireGroups && !result.draft) throw new Error(content || '模型没有生成有效的分组。')
    if (!content && !result.draft) throw new Error('模型未返回内容。')
    completed = !warning
    return {
      ...result,
      content: content || '已生成整理草稿。',
      contextMessages: guard.context(),
      run_id: runId,
      usage: guard.usage,
      warning,
    }
  } finally {
    signal.removeEventListener('abort', abort)
    controls.close()
    await meter.finish(signal.aborted ? 'cancelled' : completed ? 'completed' : 'failed')
  }
}
