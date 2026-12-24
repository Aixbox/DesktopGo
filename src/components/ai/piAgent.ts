import {
  Agent,
  type AgentEvent,
  type AgentOptions,
  type StreamFn,
} from '@earendil-works/pi-agent-core'
import type { Api, Model } from '@earendil-works/pi-ai'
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
  historyMessages,
  initialUsage,
  type ChatTurn,
} from './agentContext'

export interface PiRun {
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
  const result = event.result?.details
  if (event.isError) {
    const error = event.result?.content?.find(
      (part: { type: string }) => part.type === 'text'
    )?.text
    return JSON.stringify({ ok: false, error: error ?? result?.error })
  }
  if (result?.icons) {
    const examples = result.icons
      .slice(0, 3)
      .map(({ key, name }: { key: string; name: string }) => [key, name].join(' '))
    return JSON.stringify({
      ok: true,
      count: result.icons.length,
      total: result.total,
      nextCursor: result.nextCursor,
      examples,
    })
  }
  if (result?.preferences !== undefined) return JSON.stringify({ ok: true })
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

function relay(event: AgentEvent, emit: Emit, separator: string) {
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
        emit('toolPending', { toolName: block.name, toolCallId: block.id })
    }
  } else if (event.type === 'tool_execution_start') {
    emit('toolCall', {
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      detail: JSON.stringify(event.args),
    })
  } else if (event.type === 'tool_execution_end') {
    emit('toolResult', {
      toolName: event.toolName,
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

function createGuard(run: AgentRun, tools: ReturnType<typeof createPiTools>, emit: Emit) {
  const usage = initialUsage(run.model)
  let force = false
  let maxTokens = run.model.maxTokens
  let modelError = ''
  let content = ''
  let first = true
  const agent: Agent = new Agent({
    initialState: {
      model: run.model,
      systemPrompt: systemPrompt(run),
      tools: run.test ? [] : tools.tools,
      messages: historyMessages(
        [
          ...(run.summary
            ? [
                { role: 'user', content: `早期对话摘要（仅供参考）：${run.summary}` },
                { role: 'assistant', content: '已收到历史摘要。' },
              ]
            : []),
          ...run.messages.slice(0, -1),
        ],
        run.model
      ),
      thinkingLevel: run.config.reasoningEffort === 'none' ? 'off' : run.config.reasoningEffort,
    },
    sessionId: run.config.cacheRetention === 'none' ? undefined : run.sessionId,
    toolExecution: 'sequential',
    prepareRequest: ({ context }) => {
      run.signal.throwIfAborted()
      const fit = fitContext(context.messages, run.model, force)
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
      if (fit.compacted) return { context: { ...context, messages: fit.messages } }
    },
    streamFn: (model, context, options) => run.streamFn(model, context, { ...options, maxTokens }),
    afterToolCall: toolFeedback(),
    finishTurn: () => {
      if (run.signal.aborted) return { action: 'end' }
    },
  })
  agent.subscribe(event => {
    if (event.type === 'turn_start') first = true
    if (relay(event, emit, first && content ? '\n\n' : '')) first = false
    if (event.type !== 'message_end' || event.message.role !== 'assistant') return
    const msg = event.message
    accountUsage(usage, msg.usage, msg)
    emit('usage', { usage: { ...usage } })
    if (msg.stopReason === 'error' || msg.stopReason === 'aborted')
      modelError = msg.errorMessage || msg.stopReason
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

export async function executePiAgent(run: AgentRun) {
  const { requestId: runId, signal } = run
  signal.throwIfAborted()
  const current = run.messages[run.messages.length - 1]?.content.trim()
  if (!current) throw new Error('缺少用户消息。')
  const emit: Emit = (phase, data = {}) =>
    run.emit({ runId, phase, message: '', at: Date.now(), ...data })
  const tools = createPiTools({
    signal,
    frequent: run.frequent,
    checkpoint: run.checkpoint,
    pageLimit:
      run.model.contextWindow < SMALL_CONTEXT
        ? 4
        : Math.max(5, Math.min(200, Math.floor(run.model.contextWindow / 500))),
    load: async () => {
      if (run.snapshot) return run.snapshot
      if (!run.loadSnapshot) throw new Error('无法读取启动台布局。')
      return run.loadSnapshot()
    },
  })
  const guard = createGuard(run, tools, emit)
  const abort = () => guard.agent.abort()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await guard.agent.prompt(current)
    await guard.recover()
    const result = tools.result()
    const warning = signal.aborted
      ? String(signal.reason?.message || '已停止生成。')
      : guard.error()
    const content = guard.content()
    if (warning && !result.draft) throw new Error(warning)
    if (run.requireGroups && !result.draft) throw new Error(content || '模型没有生成有效的分组。')
    if (!content && !result.draft) throw new Error('模型未返回内容。')
    return {
      ...result,
      content: content || '已生成整理草稿。',
      contextMessages: captureTurnContext(guard.agent.state.messages, run.model),
      run_id: runId,
      usage: guard.usage,
      warning,
    }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
