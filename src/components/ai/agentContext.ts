import type { Api, Model, Message, Usage } from '@earendil-works/pi-ai'
import {
  calculateContextTokens,
  estimateContextTokens,
  estimateMessageTokens,
} from '@earendil-works/pi-ai/utils/estimate'
import type { AiOrganizeMessage, AiOrganizeSession } from '../../lib/aiOrganizeSessions'
import { replayAssistantContent, turnContext, type AiContextMessage } from '../../lib/aiTurnContext'

export interface ChatTurn {
  role: string
  content: string
  contextMessages?: AiContextMessage[]
}
export interface AgentUsage {
  model: string
  contextWindow: number
  contextTokens: number
  contextEstimated?: boolean
  systemTokens: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  cacheWriteTokens: number
  totalTokens: number
  requests: number
  compactions: number
}
export function initialUsage(model: Pick<Model<Api>, 'id' | 'contextWindow'>): AgentUsage {
  return {
    model: model.id,
    contextWindow: model.contextWindow,
    contextTokens: 0,
    contextEstimated: true,
    systemTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    requests: 0,
    compactions: 0,
  }
}
export function accountUsage(total: AgentUsage, usage: Usage, completion?: Message) {
  const input = usage.input + usage.cacheRead + usage.cacheWrite
  total.requests++
  total.inputTokens += input
  total.outputTokens += usage.output
  total.cachedTokens += usage.cacheRead
  total.cacheWriteTokens += usage.cacheWrite
  // Each usage report already accounts for the session history sent to the model.
  // The aggregate counts repeated input, so only this report measures the window.
  const reported = calculateContextTokens(usage)
  total.totalTokens += reported
  const missingInput = reported <= usage.output
  const missingOutput =
    reported === input && completion?.role === 'assistant' && completion.content.length > 0
  // An incomplete report or a smaller usage sample must not erase a confirmed
  // prefix. prepareRequest resets this value when it actually shortens history.
  const confirmed = total.contextEstimated === false ? total.contextTokens : 0
  const valid = !missingInput && !missingOutput && Number.isSafeInteger(reported)
  total.contextTokens = valid ? Math.max(confirmed, reported) : confirmed
  total.contextEstimated = !total.contextTokens
}

export function estimateText(text: string) {
  const wide = text.match(/[\u0080-\uffff]/g)?.length ?? 0
  return Math.ceil((text.length - wide) / 3.25 + wide * 1.35)
}

function isCompletedPair(user: AiOrganizeMessage | undefined, reply: AiOrganizeMessage) {
  return (
    reply.role === 'assistant' &&
    (!reply.status || reply.status === 'success') &&
    user?.role === 'user' &&
    user.content.trim() &&
    reply.content.trim()
  )
}

// Work in complete user/assistant pairs. An interrupted reply, error placeholder or
// queued instruction must not become a successful previous turn.
export function completedTurns(messages: AiOrganizeMessage[]) {
  const turns: ChatTurn[] = []
  for (const [i, msg] of messages.entries()) {
    const user = messages[i - 1]
    if (isCompletedPair(user, msg)) {
      const contextMessages = turnContext(msg)
      turns.push(
        { role: 'user', content: user.content },
        {
          role: 'assistant',
          content: msg.content,
          ...(contextMessages?.length ? { contextMessages } : {}),
        }
      )
    }
  }
  return turns
}

function summarize(turns: ChatTurn[], previous = '') {
  const constraints = new Set<string>()
  const rows = []
  for (const turn of turns) {
    const text = turn.content.replace(/\s+/g, ' ').trim()
    if (turn.role === 'user') {
      for (const part of text.split(/(?<=[。！？.!?])/)) {
        if (/不要|禁止|必须|保留|始终|以后|不能|只需|never|always|must|do not|keep /i.test(part))
          constraints.add(part.slice(0, 200))
      }
    }
    rows.push(`${turn.role === 'user' ? '用户' : '助手'}: ${text.slice(0, 120)}`)
  }
  return [
    [...constraints].join('\n').slice(0, 800),
    previous.slice(0, 900),
    rows.join('\n').slice(-1100),
  ]
    .filter(Boolean)
    .join('\n')
}

export function transcriptMessages(session: AiOrganizeSession | null) {
  if (!session) return []
  return session.archivedMessages?.length
    ? [...session.archivedMessages, ...session.messages]
    : session.messages
}

export function conversationTurns(session: AiOrganizeSession | null) {
  return transcriptMessages(session).filter(message => message.role === 'user')
}

function contextHistory(session: AiOrganizeSession) {
  const messages = transcriptMessages(session)
  if (!session.compactedThrough) return messages
  return messages.slice(messages.findIndex(item => item.id === session.compactedThrough) + 1)
}

export function sessionTurns(session: AiOrganizeSession) {
  return completedTurns(contextHistory(session))
}

export function sessionUsage(session: AiOrganizeSession | null, live?: AgentUsage) {
  const totals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    requests: 0,
    compactions: 0,
  }
  let last: AgentUsage | undefined
  function add(usage: AgentUsage) {
    totals.inputTokens += usage.inputTokens ?? 0
    totals.outputTokens += usage.outputTokens ?? 0
    totals.cachedTokens += usage.cachedTokens ?? 0
    totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0
    totals.totalTokens += usage.totalTokens ?? 0
    totals.requests += usage.requests ?? 0
    totals.compactions += usage.compactions ?? 0
    last = usage
  }
  for (const message of session?.archivedMessages ?? []) {
    if (message.usage) add(message.usage)
  }
  // Older archives only have a total. Newer archived messages also carry
  // breakdowns, already included in archivedTokens when the pair was evicted.
  const legacyTokens = Math.max(0, (session?.archivedTokens ?? 0) - totals.totalTokens)
  totals.totalTokens += legacyTokens
  for (const message of session?.messages ?? []) {
    if (!message.usage || (live && message.status === 'running') || message.usage === live) continue
    add(message.usage)
  }
  if (live) add(live)
  return { latest: last, ...totals, legacyTokens }
}

// A usage report for a growing prefix already covers the previous turns. Adding
// the reports together would count the same history again on every model call.
export function contextReadout(
  session: AiOrganizeSession | null,
  model: string | undefined,
  limit: number | undefined,
  live?: AgentUsage
) {
  let used: number | undefined
  let windowSize: number | undefined
  function include(report: AgentUsage) {
    if (report.model !== model || (limit !== undefined && report.contextWindow !== limit)) {
      used = undefined
      return
    }
    if (report.compactions > 0 || windowSize !== report.contextWindow) used = undefined
    windowSize = report.contextWindow
    if (
      report.contextEstimated === false &&
      Number.isSafeInteger(report.contextTokens) &&
      report.contextTokens > 0
    )
      used = Math.max(used ?? 0, report.contextTokens)
  }
  for (const message of transcriptMessages(session)) {
    if (message.usage && !(live && message.status === 'running')) include(message.usage)
    if (session?.contextResetAfter && message.id === session.contextResetAfter) used = undefined
  }
  if (live) include(live)
  return { limit, used }
}

export function compactSession(session: AiOrganizeSession, keep = 4): AiOrganizeSession {
  const messages = contextHistory(session)
  const turns = completedTurns(messages)
  const removed = Math.max(0, turns.length - keep)
  // Even a single exchange can contain many pages of tool results. A manual
  // compact can release those pages while retaining the question and answer.
  if (!removed && !turns.some(turn => turn.contextMessages?.length)) return session
  let remaining = removed
  let through = session.compactedThrough
  const release = new Set<string>()
  for (let i = 1; i < messages.length; i++) {
    if (removed && !remaining) break
    if (!isCompletedPair(messages[i - 1], messages[i])) continue
    release.add(messages[i].id)
    if (!remaining) continue
    through = messages[i].id
    remaining -= 2
  }
  const compact = (message: AiOrganizeMessage) =>
    release.has(message.id) && turnContext(message)?.length
      ? { ...message, contextMessages: [] }
      : message
  return {
    ...session,
    messages: session.messages.map(compact),
    archivedMessages: session.archivedMessages?.map(compact),
    summary: removed ? summarize(turns.slice(0, removed), session.summary) : session.summary,
    compactedThrough: through,
    contextResetAfter: session.messages[session.messages.length - 1]?.id,
  }
}

export function historyMessages(turns: ChatTurn[], model: Model<Api>): Message[] {
  const zero = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
  const messages: Message[] = []
  for (const { role, content, contextMessages } of turns) {
    if (role !== 'assistant') {
      messages.push({ role: 'user', content, timestamp: messages.length })
      continue
    }
    const plain: AiContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: content }],
    }
    for (const message of contextMessages?.length ? contextMessages : [plain]) {
      const timestamp = messages.length
      if (message.role === 'toolResult') {
        messages.push({ ...message, timestamp })
      } else {
        messages.push({
          role: 'assistant',
          content: replayAssistantContent(message, model),
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: zero,
          stopReason: message.content.some(block => block.type === 'toolCall') ? 'toolUse' : 'stop',
          timestamp,
        })
      }
    }
  }
  return messages
}

function weight(message: Message) {
  if (
    (message.role === 'user' || message.role === 'assistant') &&
    typeof message.content !== 'string' &&
    message.content.length === 1 &&
    message.content[0].type === 'text'
  ) {
    return estimateText(message.content[0].text) + 8
  }
  const text =
    typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
  const extra =
    message.role === 'system' ? estimateText(JSON.stringify(message.toolsAdded ?? [])) : 0
  return 8 + Math.max(estimateMessageTokens(message), estimateText(text) + extra)
}

function toolSummary(message: Message): Message {
  if (
    message.role !== 'toolResult' ||
    message.isError ||
    message.toolName === 'get_user_preferences'
  )
    return message
  const text = message.content.find(item => item.type === 'text')?.text
  if (!text || text.length < 320) return message
  try {
    const { nextCursor, total, scope, icons, grid, itemsPerPage } = JSON.parse(text)
    const brief = {
      scope,
      total,
      nextCursor,
      count: icons?.length,
      compressed: true,
      itemsPerPage,
      page: grid?.page,
      nextRow: grid?.nextRow,
      note: grid
        ? '用 get_layout(page, start_row) 重新核对当前网格、名称和占格。'
        : '按需用 search_icons 或 get_current_draft 重新查询。',
    }
    return { ...message, content: [{ type: 'text', text: JSON.stringify(brief) }] }
  } catch {
    return message
  }
}

// Measure every request, but only rewrite the transcript near the window limit.
// The lower target leaves room for the next few tool calls without repeated compactions.
export const AUTO_COMPACT_RATIO = 0.85
const COMPACT_TARGET_RATIO = 0.65

function totalWeight(messages: Message[]) {
  return messages.reduce((total, message) => total + weight(message), 0)
}

// A provider's last measured prefix already includes the system prompt, tools,
// and cached input. Estimate only the subsequent messages in this same run.
function inputTokens(messages: Message[]) {
  const { lastUsageIndex, usageTokens } = estimateContextTokens(messages)
  if (lastUsageIndex !== null) {
    const last = messages[lastUsageIndex]
    if (
      last.role === 'assistant' &&
      (last.usage.input || last.usage.cacheRead || last.usage.cacheWrite)
    ) {
      return usageTokens + totalWeight(messages.slice(lastUsageIndex + 1))
    }
  }
  return totalWeight(messages)
}

// Keep each assistant call and its results together. Never summarize the latest
// batch, including when one turn contains several parallel tool calls.
function fitToolBatches(recent: Message[], budget: number) {
  const batches: Message[][] = []
  for (const message of recent) {
    if (message.role === 'assistant' || !batches.length) batches.push([])
    batches[batches.length - 1].push(message)
  }
  const kept: Message[] = []
  let tokens = 0
  for (const batch of batches.reverse()) {
    const next = kept.length ? batch.map(toolSummary) : batch
    const size = totalWeight(next)
    if (kept.length && tokens + size > budget) break
    kept.unshift(...next)
    tokens += size
  }
  return { kept, tokens }
}

function fitHistory(history: Message[], budget: number, force: boolean, model: Model<Api>) {
  let remaining = history.length
  let room = budget
  let retainedHistory = 0
  const summaryReserve = Math.min(900, Math.floor(budget * 0.15))
  if (!force && totalWeight(history) <= budget) return { kept: history }
  // Every user message starts an indivisible turn, including all of its calls,
  // results and the final reply. Count retained user/assistant pairs for storage.
  while (remaining && (!force || remaining === history.length)) {
    let start = remaining - 1
    while (start > 0 && history[start].role !== 'user') start--
    const size = totalWeight(history.slice(start, remaining))
    if (size > room - summaryReserve) break
    remaining = start
    retainedHistory += 2
    room -= size
  }
  const kept = history.slice(remaining)
  if (remaining > 0 && room > 100) {
    const earlier = history
      .slice(0, remaining)
      .filter(message => message.role === 'user' || message.role === 'assistant')
      .map(m => ({
        role: m.role,
        content:
          typeof m.content === 'string'
            ? m.content
            : m.content.map(item => (item.type === 'text' ? item.text : '')).join(''),
      }))
    const summary = summarize(earlier).slice(0, Math.floor((room - 60) / 2))
    const digest = historyMessages(
      [
        { role: 'user', content: `旧对话摘要（仅供参考）：\n${summary}` },
        { role: 'assistant', content: '已收到历史摘要。' },
      ],
      model
    )
    if (totalWeight(digest) < Math.min(room, totalWeight(history.slice(0, remaining))))
      kept.unshift(...digest)
  }
  return { kept, retainedHistory: remaining ? retainedHistory : undefined }
}

function clearPreviousUsage(message: Message): Message {
  // Usage on a previous response refers to the uncompressed prefix.
  if (message.role !== 'assistant') return message
  return {
    ...message,
    usage: { ...message.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  }
}

interface ContextFit {
  messages: Message[]
  tokens: number
  systemTokens: number
  compacted: boolean
  maxTokens: number
  retainedHistory?: number
}

export function fitContext(messages: Message[], model: Model<Api>, force = false): ContextFit {
  const window = model.contextWindow
  const safety = Math.min(4096, Math.ceil(window * 0.05))
  const minimumOutput = Math.min(256, Math.floor(window * 0.1), model.maxTokens)
  let latest = messages.length - 1
  while (latest >= 0 && messages[latest].role !== 'user') latest--
  if (latest < 0) throw new Error('缺少用户消息。')
  const system = messages.slice(0, latest).filter(m => m.role === 'system')
  const systemTokens = totalWeight(system)
  const before = inputTokens(messages)
  const outputLimit = (tokens: number) =>
    Math.min(
      model.maxTokens,
      window - safety - tokens,
      force
        ? Math.max(16, Math.min(Math.floor(model.maxTokens / 2), Math.floor(window * 0.1)))
        : model.maxTokens
    )
  const unchanged = {
    messages,
    tokens: before,
    systemTokens,
    compacted: false,
    maxTokens: outputLimit(before),
  }
  if (!force && before < window * AUTO_COMPACT_RATIO) return unchanged

  const current = messages[latest]
  const history = messages.slice(0, latest).filter(m => m.role !== 'system')
  const target = Math.floor(window * (force ? 0.5 : COMPACT_TARGET_RATIO))
  const pinned = systemTokens + weight(current)
  const tools = fitToolBatches(messages.slice(latest + 1), target - pinned)
  const required = pinned + tools.tokens
  const { kept, retainedHistory } = fitHistory(
    history,
    Math.max(0, target - required),
    force,
    model
  )
  const tokens = required + totalWeight(kept)
  const compacted = tokens < totalWeight(messages)
  if ((compacted ? outputLimit(tokens) : unchanged.maxTokens) < minimumOutput) {
    throw new Error(
      '当前请求或最新工具结果超过模型上下文，请缩短要求、减少批量图标或增大模型窗口。'
    )
  }
  if (!compacted) return unchanged
  return {
    messages: [...system, ...kept, current, ...tools.kept].map(clearPreviousUsage),
    tokens,
    systemTokens,
    compacted: true,
    maxTokens: outputLimit(tokens),
    retainedHistory,
  }
}
