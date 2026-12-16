import {
  archiveMessage,
  createAiOrganizeId,
  createAiOrganizeSession,
  createAiOrganizeSessionTitle,
  MAX_AI_ORGANIZE_MESSAGES,
  type AiOrganizeMessage,
  type AiOrganizeSession,
  type AiOrganizeSnapshot,
} from '../../lib/aiOrganizeSessions'
import { compactSession, sessionTurns, type AgentUsage } from './agentContext'
import { draftGroups, type LayoutDraft } from './draftLayout'

export function toLayoutDraft(snapshot?: AiOrganizeSnapshot): LayoutDraft | undefined {
  if (!snapshot?.layout || !snapshot.layoutVersion) return
  return {
    layout: snapshot.layout,
    version: snapshot.layoutVersion,
    websites: snapshot.websiteAdditions ?? [],
  }
}

export function draftSnapshot(
  draft: LayoutDraft,
  runId: string,
  prompt: string
): AiOrganizeSnapshot {
  const groups = draftGroups(draft.layout)
  const leftover = draft.layout.items.flatMap(item => (item.type === 'icon' ? [item.key] : []))
  return {
    id: `snapshot-${runId}`,
    createdAt: Date.now(),
    prompt,
    runId,
    groups,
    leftover,
    layout: draft.layout,
    layoutVersion: draft.version,
    sourcePreview: draft.sourcePreview,
    summary: groups
      .slice(0, 8)
      .map(group => `${group.folder_name}(${group.icon_keys.length})`)
      .join('，'),
    websiteAdditions: draft.websites,
  }
}

export function forkBefore(
  session: AiOrganizeSession,
  messageId: string
): AiOrganizeSession | undefined {
  const end = session.messages.findIndex(m => m.id === messageId)
  if (end < 1 || session.messages[end - 1].role !== 'user') return
  const messages = session.messages.slice(0, end - 1)
  const ids = new Set(messages.map(m => m.snapshotId).filter(Boolean))
  const snapshots = session.snapshots.filter(s => ids.has(s.id))
  const hasSummary =
    !session.compactedThrough ||
    messages.some(m => m.id === session.compactedThrough) ||
    session.archivedMessages?.some(m => m.id === session.compactedThrough)
  return {
    ...createAiOrganizeSession(`${session.title} ↗`),
    messages,
    archivedMessages: session.archivedMessages,
    archivedTokens: session.archivedTokens,
    snapshots,
    contextResetAfter: session.contextResetAfter,
    summary: hasSummary ? session.summary : undefined,
    compactedThrough: hasSummary ? session.compactedThrough : undefined,
    activeSnapshotId: snapshots[snapshots.length - 1]?.id,
  }
}

// Rich messages have a storage limit independent of the model's token budget.
// Preserve every started turn for navigation, including interruptions and failures.
function reserveMessagePair(session: AiOrganizeSession): AiOrganizeSession {
  const count = session.messages.length + 2 - MAX_AI_ORGANIZE_MESSAGES
  if (count <= 0) return session
  const evicted = session.messages.slice(0, count).map(archiveMessage)
  const archivedTokens = session.messages
    .slice(0, count)
    .reduce((sum, message) => sum + (message.usage?.totalTokens ?? 0), session.archivedTokens ?? 0)
  return {
    ...session,
    messages: session.messages.slice(count),
    archivedTokens,
    archivedMessages: [...(session.archivedMessages ?? []), ...evicted],
  }
}

export function beginSessionRun(
  session: AiOrganizeSession,
  instruction: string,
  edit: boolean,
  baseSnapshotId?: string
) {
  const now = Date.now()
  const runId = createAiOrganizeId('ai-run')
  const user: AiOrganizeMessage = {
    id: createAiOrganizeId('ai-message'),
    role: 'user',
    content: instruction,
    createdAt: now,
    status: 'success',
  }
  const assistant: AiOrganizeMessage = {
    id: createAiOrganizeId('ai-message'),
    role: 'assistant',
    content: '任务未完成，输入 /retry 可继续。',
    createdAt: now + 1,
    status: 'running',
    runId,
    edit,
    baseSnapshotId,
  }
  const base = reserveMessagePair(session)
  const messages = [...sessionTurns(base), { role: 'user', content: instruction }]
  const running: AiOrganizeSession = {
    ...base,
    updatedAt: now,
    title: base.messages.length ? base.title : createAiOrganizeSessionTitle(instruction, now),
    messages: [...base.messages, user, assistant],
  }
  let history = base
  function onCompactHistory(keep: number) {
    if (keep < messages.length - 1) history = compactSession(base, keep)
  }
  function update(
    patch: Partial<AiOrganizeMessage>,
    snapshot?: AiOrganizeSnapshot,
    usage?: AgentUsage
  ) {
    const next = { ...assistant, ...patch, usage, snapshotId: snapshot?.id }
    return {
      ...running,
      contextResetAfter: history.contextResetAfter,
      summary: history.summary,
      compactedThrough: history.compactedThrough,
      updatedAt: Date.now(),
      archivedMessages: history.archivedMessages,
      messages: [...history.messages, user, next],
      activeSnapshotId: snapshot?.id ?? base.activeSnapshotId,
      snapshots: snapshot ? [...base.snapshots, snapshot].slice(-12) : base.snapshots,
    }
  }
  return { runId, running, messages, update, onCompactHistory }
}
