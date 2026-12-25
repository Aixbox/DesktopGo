import type { PlanRef } from '../components/ai/contracts/capability'
import type { PersistedLayout } from '../components/icon-grid/model'
import type { AgentUsage } from '../components/ai/agentContext'
import { invoke } from '@tauri-apps/api/core'
import { normalizeAiFolderSize, type AiGroup } from './aiOrganize'
import { normalizeTurnContext, turnContext, type AiContextMessage } from './aiTurnContext'

export type AiWebsitePlacement = 'grid' | 'dock' | 'folder'

export interface AiWebsiteAddition {
  url: string
  display_name: string
  placement: AiWebsitePlacement
  folder_name?: string
}

const AI_ORGANIZE_SESSIONS_KEY = 'desktopgo.ai.organize.sessions.v1'
const MAX_AI_ORGANIZE_SESSIONS = 18
export const MAX_AI_ORGANIZE_MESSAGES = 48
export const MAX_AI_ORGANIZE_SNAPSHOTS = 12

// 思考轨迹只保留尾部若干字符，避免长推理把会话存储撑爆。
export const MAX_REASONING_TRACE_CHARS = 6000

export type AiOrganizeMessageRole = 'user' | 'assistant'
export type AiOrganizeMessageStatus = 'running' | 'success' | 'failed' | 'interrupted'

/** 多轮 agent 循环中的一段独立推理（工具调用会切分推理流）。 */
export interface AiReasoningSegment {
  text: string
  /** null 为最后一段；旧记录没有该字段，按下标与工具匹配。 */
  beforeToolId?: string | null
  /** 该段思考耗时（毫秒）。 */
  ms?: number
}

/** 多轮 agent 循环中的一次工具调用记录。 */
export interface AiToolCallRecord {
  id: string
  /** Provider ID used to match streamed arguments and execution results. */
  callId?: string
  name: string
  argsText?: string
  resultText?: string
  state: 'success' | 'error'
}

export type AiReplyPart =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'tool'; record: AiToolCallRecord }

export interface AiOrganizeMessage {
  id: string
  role: AiOrganizeMessageRole
  content: string
  /** Ordered display blocks can be shortened independently of the model history. */
  parts?: AiReplyPart[]
  /** An empty array marks tool history removed by compaction. */
  contextMessages?: AiContextMessage[]
  createdAt: number
  status?: AiOrganizeMessageStatus
  usage?: AgentUsage
  edit?: boolean
  baseSnapshotId?: string
  runId?: string
  snapshotId?: string
  error?: string
  reasoning?: string
  /** 思考阶段耗时（毫秒），折叠的思考标题会展示“思考了 X 秒”。 */
  reasoningMs?: number
  /** 整轮回复总耗时（毫秒，从发出请求到收尾），完成后在操作栏展示“用时 Xs”。 */
  responseMs?: number
  /** 多轮 agent 循环的分段推理；与 reasoning 单流并存，渲染时优先。 */
  reasoningSegments?: AiReasoningSegment[]
  toolCalls?: AiToolCallRecord[]
}

export interface AiOrganizeSnapshot {
  id: string
  planNumber?: number
  /** Local journal link only; never authorization or execution data. */
  planRef?: PlanRef
  layoutVersion?: string
  layout?: PersistedLayout
  /** Only valid in the current pair of windows; never restored from disk. */
  sourcePreview?: { id: string; revision: number }
  createdAt: number
  prompt: string
  groups: AiGroup[]
  leftover: string[]
  runId?: string
  summary?: string
  websiteAdditions?: AiWebsiteAddition[]
}

export interface AiOrganizeSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: AiOrganizeMessage[]
  /** Archived messages retain text, navigation anchors and per-turn usage. */
  archivedMessages?: AiOrganizeMessage[]
  /** Includes legacy archives that only stored the total. */
  archivedTokens?: number
  contextResetAfter?: string
  snapshots: AiOrganizeSnapshot[]
  activeSnapshotId?: string
  summary?: string
  compactedThrough?: string
}

interface AiOrganizeSessionsPayload {
  sessions: AiOrganizeSession[]
}

export const createAiOrganizeId = (prefix: string) => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export const createAiOrganizeSessionTitle = (prompt: string, createdAt: number) => {
  const normalizedPrompt = prompt.replace(/\s+/g, ' ').trim()
  if (normalizedPrompt) {
    return normalizedPrompt.length > 18 ? `${normalizedPrompt.slice(0, 18)}...` : normalizedPrompt
  }

  return new Intl.DateTimeFormat(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(createdAt))
}

export const createAiOrganizeSession = (title?: string): AiOrganizeSession => {
  const now = Date.now()
  return {
    id: createAiOrganizeId('ai-session'),
    title: title?.trim() || '新的整理对话',
    createdAt: now,
    updatedAt: now,
    messages: [],
    snapshots: [],
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value) && typeof value === 'object'
}

const asString = (value: unknown, fallback = '') => {
  return typeof value === 'string' ? value : fallback
}

const asNumber = (value: unknown, fallback = Date.now()) => {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

const getLast = <T>(items: T[]): T | undefined => items[items.length - 1]

const normalizeGroups = (value: unknown): AiGroup[] => {
  if (!Array.isArray(value)) return []

  return value
    .filter(isRecord)
    .map(group => {
      const rawIconKeys = group.icon_keys ?? group.iconKeys
      const iconKeys = Array.isArray(rawIconKeys)
        ? rawIconKeys.filter(
            (key): key is string => typeof key === 'string' && key.trim().length > 0
          )
        : []
      return {
        folder_name: asString(group.folder_name ?? group.folderName).trim(),
        icon_keys: iconKeys,
        folder_size: normalizeAiFolderSize(
          group.folder_size ?? group.folderSize ?? group.size,
          iconKeys.length
        ),
      }
    })
    .filter(group => group.folder_name.length > 0 && group.icon_keys.length > 0)
}

const MAX_REASONING_SEGMENTS = 12
// Only routine successes age out. A later successful retry must not erase the
// arguments and failure reason needed to understand an earlier attempt.
const RECENT_TOOL_DETAILS = 12

const normalizeReasoningSegments = (value: unknown): AiReasoningSegment[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const segments = value
    .filter(isRecord)
    .map(segment => ({
      text: asString(segment.text),
      beforeToolId:
        segment.beforeToolId === null ? null : asString(segment.beforeToolId) || undefined,
      ms:
        typeof segment.ms === 'number' && Number.isFinite(segment.ms) && segment.ms > 0
          ? Math.round(segment.ms)
          : undefined,
    }))
    .filter(segment => segment.text.trim().length > 0)
    .map(segment => ({
      ...segment,
      text: segment.text.slice(-MAX_REASONING_TRACE_CHARS),
    }))
    .slice(-MAX_REASONING_SEGMENTS)
  return segments.length > 0 ? segments : undefined
}

function normalizeTool(record: unknown, index: number): AiToolCallRecord | undefined {
  if (!isRecord(record) || !asString(record.name).trim()) return
  return {
    id: asString(record.id, `ai-tool-${index}`),
    name: asString(record.name).trim(),
    argsText: asString(record.argsText).slice(0, MAX_REASONING_TRACE_CHARS) || undefined,
    resultText: asString(record.resultText).slice(0, MAX_REASONING_TRACE_CHARS) || undefined,
    state: record.state === 'error' ? 'error' : 'success',
  }
}

function retainToolDetails(record: AiToolCallRecord, positionFromEnd: number): AiToolCallRecord {
  if (record.state === 'error' || positionFromEnd <= RECENT_TOOL_DETAILS) return record
  return { id: record.id, name: record.name, state: record.state }
}

const normalizeToolCalls = (value: unknown): AiToolCallRecord[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const records = value
    .map(normalizeTool)
    .filter((record): record is AiToolCallRecord => !!record)
    .map((record, index, all) => retainToolDetails(record, all.length - index))
  return records.length > 0 ? records : undefined
}

function normalizeReplyParts(value: unknown): AiReplyPart[] | undefined {
  if (!Array.isArray(value)) return
  const parts: AiReplyPart[] = []
  let reasoning = 0
  let tools = 0
  // Bound stored details without losing the positions of earlier tool calls.
  for (let i = value.length - 1; i >= 0; i--) {
    const part = value[i]
    if (!isRecord(part)) continue
    if (part.type === 'tool') {
      const record = normalizeTool(part.record, i)
      if (!record) continue
      parts.push({ type: 'tool', record: retainToolDetails(record, ++tools) })
    } else if (part.type === 'text' && typeof part.text === 'string') {
      parts.push({ type: 'text', text: part.text })
    } else if (part.type === 'reasoning' && ++reasoning <= MAX_REASONING_SEGMENTS) {
      const text = asString(part.text).slice(-MAX_REASONING_TRACE_CHARS)
      if (text.trim()) parts.push({ type: 'reasoning', text })
    }
  }
  return parts.length ? parts.reverse() : undefined
}

function normalizeUsage(value: unknown): AgentUsage | undefined {
  if (!isRecord(value) || typeof value.model !== 'string') return
  const count = (key: string) =>
    typeof value[key] === 'number' && Number.isFinite(value[key]) ? Math.max(0, value[key]) : 0
  return {
    model: value.model,
    inputTokens: count('inputTokens'),
    outputTokens: count('outputTokens'),
    contextWindow: count('contextWindow'),
    contextTokens: count('contextTokens'),
    contextEstimated:
      typeof value.contextEstimated === 'boolean' ? value.contextEstimated : undefined,
    systemTokens: count('systemTokens'),
    cachedTokens: count('cachedTokens'),
    cacheWriteTokens: count('cacheWriteTokens'),
    totalTokens: count('totalTokens'),
    requests: count('requests'),
    compactions: count('compactions'),
  }
}

function normalizeDraftLayout(value: unknown): PersistedLayout | undefined {
  if (
    !isRecord(value) ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.dockKeys) ||
    !Array.isArray(value.slots)
  )
    return
  if (
    value.items.some(
      item => !isRecord(item) || (item.type === 'folder' && !Array.isArray(item.children))
    )
  )
    return
  return value as unknown as PersistedLayout
}

const normalizeMessage = (value: unknown): AiOrganizeMessage | null => {
  if (!isRecord(value)) return null
  const role = value.role === 'user' || value.role === 'assistant' ? value.role : null
  if (!role) return null
  const content = asString(value.content).trim()
  if (!content) return null
  const status =
    value.status === 'running' || value.status === 'interrupted'
      ? 'interrupted'
      : value.status === 'success' || value.status === 'failed'
        ? value.status
        : undefined

  return {
    id: asString(value.id, createAiOrganizeId('ai-message')),
    role,
    content,
    parts: role === 'assistant' ? normalizeReplyParts(value.parts) : undefined,
    contextMessages: role === 'assistant' ? normalizeTurnContext(value.contextMessages) : undefined,
    createdAt: asNumber(value.createdAt),
    status,
    edit: value.edit === true || undefined,
    baseSnapshotId: asString(value.baseSnapshotId) || undefined,
    usage: normalizeUsage(value.usage),
    runId: asString(value.runId) || undefined,
    snapshotId: asString(value.snapshotId) || undefined,
    error: asString(value.error) || undefined,
    reasoning: asString(value.reasoning).slice(-MAX_REASONING_TRACE_CHARS) || undefined,
    reasoningMs:
      typeof value.reasoningMs === 'number' &&
      Number.isFinite(value.reasoningMs) &&
      value.reasoningMs > 0
        ? Math.round(value.reasoningMs)
        : undefined,
    responseMs:
      typeof value.responseMs === 'number' &&
      Number.isFinite(value.responseMs) &&
      value.responseMs > 0
        ? Math.round(value.responseMs)
        : undefined,
    reasoningSegments: normalizeReasoningSegments(value.reasoningSegments),
    toolCalls: normalizeToolCalls(value.toolCalls),
  }
}

function normalizePlanRef(value: unknown): PlanRef | undefined {
  if (!isRecord(value)) return
  const planId = asString(value.planId)
  const revision = asNumber(value.revision, 0)
  if (/^[\w-]{1,128}$/.test(planId) && Number.isSafeInteger(revision) && revision > 0)
    return { planId, revision }
}

const normalizeSnapshot = (value: unknown): AiOrganizeSnapshot | null => {
  if (!isRecord(value)) return null
  const groups = normalizeGroups(value.groups)
  const leftover = Array.isArray(value.leftover)
    ? value.leftover.filter((key): key is string => typeof key === 'string')
    : []
  const websiteAdditions: AiWebsiteAddition[] = []
  if (Array.isArray(value.websiteAdditions)) {
    value.websiteAdditions.filter(isRecord).forEach(addition => {
      const placement = addition.placement
      if (placement !== 'grid' && placement !== 'dock' && placement !== 'folder') return
      const url = asString(addition.url).trim()
      const displayName = asString(addition.display_name ?? addition.displayName).trim()
      if (!url || !displayName) return
      websiteAdditions.push({
        url,
        display_name: displayName,
        placement,
        folder_name: asString(addition.folder_name ?? addition.folderName).trim() || undefined,
      })
    })
  }

  return {
    id: asString(value.id, createAiOrganizeId('ai-snapshot')),
    planNumber: asNumber(value.planNumber, 0) || undefined,
    planRef: normalizePlanRef(value.planRef),
    layoutVersion: asString(value.layoutVersion) || undefined,
    layout: normalizeDraftLayout(value.layout),
    createdAt: asNumber(value.createdAt),
    prompt: asString(value.prompt),
    groups,
    leftover,
    runId: asString(value.runId) || undefined,
    summary: asString(value.summary) || undefined,
    websiteAdditions: websiteAdditions.length ? websiteAdditions : undefined,
  }
}

export function archiveMessage(message: AiOrganizeMessage): AiOrganizeMessage {
  const { id, role, content, createdAt, status, error, usage } = message
  const contextMessages = role === 'assistant' ? turnContext(message) : undefined
  return { id, role, content, createdAt, status, error, usage, contextMessages }
}

function readArchive(value: Record<string, unknown>) {
  if (Array.isArray(value.archivedMessages))
    return value.archivedMessages
      .map(normalizeMessage)
      .filter((message): message is AiOrganizeMessage => Boolean(message))
      .map(archiveMessage)
  // The previous format retained successful pairs with no IDs or timestamps.
  const turns: AiOrganizeMessage[] = []
  const legacy = value.earlierTurns
  if (!Array.isArray(legacy)) return turns
  for (let i = 0; i + 1 < legacy.length; i += 2) {
    const user = legacy[i],
      assistant = legacy[i + 1]
    if (
      user?.role !== 'user' ||
      assistant?.role !== 'assistant' ||
      !asString(user.content).trim() ||
      !asString(assistant.content).trim()
    )
      continue
    turns.push(
      { id: `archive-${i}`, role: 'user', content: user.content, createdAt: 0 },
      { id: `archive-${i + 1}`, role: 'assistant', content: assistant.content, createdAt: 0 }
    )
  }
  return turns
}

const normalizeSession = (value: unknown): AiOrganizeSession | null => {
  if (!isRecord(value)) return null
  const now = Date.now()
  const messages = Array.isArray(value.messages)
    ? value.messages
        .map(normalizeMessage)
        .filter((message): message is AiOrganizeMessage => Boolean(message))
    : []
  const snapshots = Array.isArray(value.snapshots)
    ? value.snapshots
        .map(normalizeSnapshot)
        .filter((snapshot): snapshot is AiOrganizeSnapshot => Boolean(snapshot))
    : []
  snapshots.forEach((snapshot, index) => {
    snapshot.planNumber ??= index + 1
  })
  const archive = readArchive(value)
  const overflow = messages.slice(0, -MAX_AI_ORGANIZE_MESSAGES)
  archive.push(...overflow.map(archiveMessage))
  if (
    !archive.length &&
    !messages.length &&
    !snapshots.length &&
    !(asNumber(value.archivedTokens, 0) > 0)
  )
    return null

  const createdAt = asNumber(value.createdAt, now)
  const title = asString(
    value.title,
    createAiOrganizeSessionTitle(messages[0]?.content ?? '', createdAt)
  )
  const activeSnapshotId = asString(value.activeSnapshotId) || getLast(snapshots)?.id

  return {
    id: asString(value.id, createAiOrganizeId('ai-session')),
    title,
    createdAt,
    updatedAt: asNumber(value.updatedAt, createdAt),
    messages: messages.slice(-MAX_AI_ORGANIZE_MESSAGES),
    archivedMessages: archive.length ? archive : undefined,
    archivedTokens: overflow.reduce(
      (sum, message) => sum + (message.usage?.totalTokens ?? 0),
      Math.max(0, asNumber(value.archivedTokens, 0))
    ),
    contextResetAfter: asString(value.contextResetAfter) || undefined,
    snapshots: snapshots.slice(-MAX_AI_ORGANIZE_SNAPSHOTS),
    activeSnapshotId,
    summary: asString(value.summary).slice(0, 3200) || undefined,
    compactedThrough: asString(value.compactedThrough) || undefined,
  }
}

const normalizeSessions = (value: unknown): AiOrganizeSession[] => {
  if (!isRecord(value) || !Array.isArray(value.sessions)) return []

  return value.sessions
    .map(normalizeSession)
    .filter((session): session is AiOrganizeSession => Boolean(session))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_AI_ORGANIZE_SESSIONS)
}

// Usage migration must not use the chat normalizer: it synthesizes dates,
// IDs and zeros for legacy data. This projection is
// deliberately read-only and never copies prompts, titles, paths or tool data.
type HistoricalUsage = Partial<
  Pick<
    AgentUsage,
    | 'model'
    | 'requests'
    | 'inputTokens'
    | 'outputTokens'
    | 'cachedTokens'
    | 'cacheWriteTokens'
    | 'totalTokens'
  >
>
type HistoricalTurn = Pick<AiOrganizeMessage, 'id' | 'role' | 'status'> & {
  createdAt?: number
  usage?: HistoricalUsage
}
export interface UsageHistorySession {
  id: string
  messages: readonly HistoricalTurn[]
  archivedMessages?: readonly HistoricalTurn[]
  archivedTokens?: number
}

function invalidHistory(): never {
  throw new Error('Invalid session history')
}
function historyCount(value: unknown) {
  if (value == null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalidHistory()
  return value
}
const historicalCounters = [
  'requests',
  'inputTokens',
  'outputTokens',
  'cachedTokens',
  'cacheWriteTokens',
  'totalTokens',
] as const
function historyTurns(raw: unknown, legacy = false): HistoricalTurn[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) invalidHistory()
  const turns: HistoricalTurn[] = []
  for (const [index, message] of raw.entries()) {
    if (!isRecord(message) || (message.role !== 'user' && message.role !== 'assistant'))
      invalidHistory()
    if (message.role !== 'assistant' || message.usage == null) continue
    const source = message.usage
    if (!isRecord(source) || Array.isArray(source)) invalidHistory()
    const usage: HistoricalUsage = {}
    for (const field of historicalCounters) {
      const value = historyCount(source[field])
      if (value !== undefined) usage[field] = value
    }
    if (!Object.keys(usage).length) continue
    if (typeof source.model === 'string') usage.model = source.model
    // Only the pre-ID archive format has a stable positional identity.
    const id = legacy && message.id === undefined ? `archive-${index}` : message.id
    if (typeof id !== 'string' || !id.trim()) invalidHistory()
    const { status, createdAt } = message
    turns.push({
      id,
      role: 'assistant',
      usage,
      createdAt:
        typeof createdAt === 'number' &&
        Number.isSafeInteger(createdAt) &&
        createdAt > 0 &&
        createdAt <= 253402300799999
          ? createdAt
          : undefined,
      status:
        status === 'failed' ||
        status === 'running' ||
        status === 'interrupted' ||
        status === 'success'
          ? status
          : undefined,
    })
  }
  return turns
}

// A missing KV row is the only non-JSON representation of a new library.
// Never include JSON parser excerpts, IPC details or session fields in an error.
async function readSessionRecords(): Promise<Record<string, unknown>[]> {
  try {
    const raw = await invoke<string | null>('get_layout_payload', { key: AI_ORGANIZE_SESSIONS_KEY })
    if (raw === null) return []
    if (typeof raw !== 'string') invalidHistory()
    const data: unknown = JSON.parse(raw)
    if (!isRecord(data) || !Array.isArray(data.sessions)) invalidHistory()
    for (const session of data.sessions) {
      if (!isRecord(session) || Array.isArray(session)) invalidHistory()
      const lists = [
        session.messages,
        session.archivedMessages,
        session.earlierTurns,
        session.snapshots,
      ]
      if (
        lists.every(list => list === undefined) &&
        historyCount(session.archivedTokens) === undefined
      )
        invalidHistory()
      for (const list of lists) {
        if (
          list !== undefined &&
          (!Array.isArray(list) || list.some(item => !isRecord(item) || Array.isArray(item)))
        )
          invalidHistory()
      }
    }
    return data.sessions
  } catch {
    return invalidHistory()
  }
}

export async function loadUsageHistory(): Promise<UsageHistorySession[]> {
  const sessions: UsageHistorySession[] = []
  for (const session of await readSessionRecords()) {
    const messages = historyTurns(session.messages)
    const archivedMessages =
      session.archivedMessages === undefined
        ? historyTurns(session.earlierTurns, true)
        : historyTurns(session.archivedMessages)
    const archivedTokens = historyCount(session.archivedTokens)
    if (!messages.length && !archivedMessages.length && !archivedTokens) continue
    if (typeof session.id !== 'string' || !session.id.trim()) invalidHistory()
    sessions.push({ id: session.id, messages, archivedMessages, archivedTokens })
  }
  return sessions
}

export const loadAiOrganizeSessions = async (): Promise<AiOrganizeSession[]> => {
  const sessions = await readSessionRecords()
  try {
    // Do not let the normalizer's per-item filtering turn damaged history into
    // an apparently writable empty library. Empty drafts may still be dropped.
    for (const session of sessions) {
      historyCount(session.archivedTokens)
      for (const list of [session.messages, session.archivedMessages, session.earlierTurns]) {
        if (!Array.isArray(list)) continue
        for (const message of list) {
          if (
            (message.role !== 'user' && message.role !== 'assistant') ||
            typeof message.content !== 'string'
          )
            invalidHistory()
          if (message.usage != null) {
            if (!isRecord(message.usage) || Array.isArray(message.usage)) invalidHistory()
            for (const field of historicalCounters) historyCount(message.usage[field])
          }
        }
      }
      if (
        session.archivedMessages === undefined &&
        Array.isArray(session.earlierTurns) &&
        readArchive(session).length !== session.earlierTurns.length
      )
        invalidHistory()
    }
    const result = normalizeSessions({ sessions })
    if (
      !result.length &&
      sessions.some(session =>
        [session.messages, session.archivedMessages, session.earlierTurns].some(
          list => Array.isArray(list) && list.length
        )
      )
    )
      invalidHistory()
    return result
  } catch {
    return invalidHistory()
  }
}

// Rapid card edits and checkpoints share one payload; finish older writes first.
let pendingSave: Promise<void> = Promise.resolve()

export const saveAiOrganizeSessions = async (sessions: AiOrganizeSession[]) => {
  const payload: AiOrganizeSessionsPayload = {
    sessions: normalizeSessions({ sessions }),
  }

  const serialized = JSON.stringify(payload)
  const write = pendingSave.then(() =>
    invoke<void>('set_layout_payload', {
      key: AI_ORGANIZE_SESSIONS_KEY,
      payload: serialized,
    })
  )
  pendingSave = write.catch(() => {})
  await write
}

export const upsertAiOrganizeSession = (
  sessions: AiOrganizeSession[],
  session: AiOrganizeSession
) => {
  return [session, ...sessions.filter(current => current.id !== session.id)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_AI_ORGANIZE_SESSIONS)
}
