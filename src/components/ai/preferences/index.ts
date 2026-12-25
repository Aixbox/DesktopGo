import { lit, obj, oneOf, union, type Static } from '@earendil-works/pi-schema'
import {
  readPreferencePolicy,
  preferenceTopics,
  type PreferencePolicy,
  type PreferenceChoice,
  type PreferenceTopic,
} from '../agentMemory'
import {
  refuse,
  success,
  type CapabilityRegistry,
  type ExecutionRequest,
  type Result,
  type Scope,
} from '../contracts/index'

export { preferenceMessages } from './messages'
export { readPreferencePolicy } from '../agentMemory'
export type { PreferencePolicy, PreferenceTopic, PreferenceChoice } from '../agentMemory'

const topic = oneOf([...preferenceTopics])
const proposal = union([
  obj({
    op: lit('set'),
    topic,
    choice: oneOf(['prefer', 'avoid', 'sidebar', 'folders', 'protect']),
  }),
  obj({ op: lit('infer'), topic, choice: oneOf(['prefer', 'avoid', 'sidebar', 'folders']) }),
  obj({ op: oneOf(['pause', 'resume', 'delete', 'undo']), topic }),
])
export type PreferenceProposal = { revision: number; change: Static<typeof proposal> }
export const preferenceTarget = (topic: PreferenceTopic) => `preferences.${topic}`

function compatible(topic: PreferenceTopic, choice: PreferenceChoice) {
  return (
    choice === 'protect' ||
    (topic === 'grouping') === (choice === 'sidebar' || choice === 'folders')
  )
}

/** Trusted task intent is ephemeral; never store it or grant authority from a preference. */
export function resolvePreference(
  memory: PreferencePolicy,
  topic: PreferenceTopic,
  task?: Exclude<PreferenceChoice, 'protect'>
) {
  const rule = memory.entries.find(r => r.topic === topic && !r.paused)
  if (rule?.choice === 'protect') return { choice: 'protect', origin: 'user' } as const
  if (task && compatible(topic, task)) return { choice: task, origin: 'task' } as const
  if (!rule || (rule.origin === 'inferred' && memory.hasLegacyRules)) return null
  return { choice: rule.choice, origin: rule.origin }
}

/** Resolve topics from actual before/after effects, never from model input. Apply to
 * both the planning scope and Authority.current at execution (including undo). */
export type PreferenceImpact = { id: string; topics: readonly PreferenceTopic[] }
export function protectScope(
  memory: PreferencePolicy,
  scope: Scope,
  impacts: readonly PreferenceImpact[]
): Scope {
  const blocked = new Set(scope.protectedIds)
  const protectedTopics = new Set(
    memory.entries.filter(r => !r.paused && r.choice === 'protect').map(r => r.topic)
  )
  const covered = new Set<string>()
  for (const { id, topics } of impacts) {
    covered.add(id)
    if (!topics.length || topics.some(t => !preferenceTopics.includes(t) || protectedTopics.has(t)))
      blocked.add(id)
  }
  for (const id of scope.allowedIds) if (!covered.has(id)) blocked.add(id)
  return { ...scope, protectedIds: [...blocked] }
}

export async function checkPreferenceWrite(
  revision: number,
  impacts: readonly PreferenceImpact[],
  read = readPreferencePolicy
): Promise<Result<null>> {
  try {
    const memory = await read()
    if (memory.revision !== revision) return refuse('conflict')
    if (!impacts.length || impacts.some(i => !i.id)) return refuse('missing')
    const checked = protectScope(
      memory,
      { allowedIds: impacts.map(i => i.id), protectedIds: [], operations: [] },
      impacts
    )
    return checked.protectedIds.length ? refuse('protected') : success(null)
  } catch {
    return refuse('unavailable')
  }
}

function query(memory: PreferencePolicy, topic: PreferenceTopic) {
  const row = memory.entries.find(r => r.topic === topic)
  return {
    revision: memory.revision,
    topic,
    entry: row ? { choice: row.choice, origin: row.origin, paused: row.paused } : null,
    effective: resolvePreference(memory, topic),
  }
}

export function previewPreference(memory: PreferencePolicy, change: PreferenceProposal['change']) {
  const before = query(memory, change.topic)
  const old = before.entry
  switch (change.op) {
    case 'set':
    case 'infer':
      if (!compatible(change.topic, change.choice)) return refuse('invalid')
      if (
        change.op === 'infer' &&
        (old || memory.deleted.includes(change.topic) || memory.hasLegacyRules)
      )
        return refuse('protected')
      break
    case 'undo':
      if (memory.undoTopic !== change.topic) return refuse('missing')
      break
    case 'pause':
    case 'resume':
    case 'delete':
      if (!old) return refuse('missing')
      if ((change.op === 'pause' && old.paused) || (change.op === 'resume' && !old.paused))
        return refuse('conflict')
  }
  return success({ before, change, next: 'review-in-local-preferences' as const })
}

/** No approval fields or write handles cross the tool boundary. A draft can only
 * prefill the local editor; the user must independently choose and confirm it. */
export function registerPreferenceCapabilities(
  registry: CapabilityRegistry,
  ports: {
    read?: () => Promise<PreferencePolicy>
    current: (request: ExecutionRequest, id: string, target: string) => Result<null>
    review: (draft: PreferenceProposal, request: ExecutionRequest) => void
  }
) {
  const read = ports.read ?? readPreferencePolicy
  const shared = {
    version: 1,
    objectTypes: ['preference'],
    resolve: ({ topic }: { topic: PreferenceTopic }) => success([preferenceTarget(topic)]),
  }
  const get = 'preferences.query',
    plan = 'preferences.plan'
  const removeQuery = registry.register({
    ...shared,
    id: get,
    description: '按主题查看长期偏好、推断与保护状态 / Read preference and protection by topic',
    aliases: ['记忆', '偏好', 'memory', 'preferences'],
    dependencies: [],
    parameters: obj({ topic }),
    risk: 'L0',
    previewable: false,
    recoverable: false,
    async execute({ topic }, request) {
      const memory = await read()
      if (request.signal.aborted) return refuse('cancelled')
      const allowed = ports.current(request, get, preferenceTarget(topic))
      return allowed.ok ? success(query(memory, topic)) : refuse(allowed.reason)
    },
  })
  const removePlan = registry.register({
    ...shared,
    id: plan,
    description:
      '预览长期偏好修改，仅本人可在本地确认 / Draft a preference change for local review only',
    aliases: ['以后', '保护', '暂停偏好', '忘记', 'remember', 'protect', 'forget'],
    dependencies: [get],
    parameters: proposal,
    risk: 'L1',
    previewable: true,
    recoverable: true,
    async execute(change, request) {
      const memory = await read()
      if (request.signal.aborted) return refuse('cancelled')
      const allowed = ports.current(request, plan, preferenceTarget(change.topic))
      if (!allowed.ok) return refuse(allowed.reason)
      const result = previewPreference(memory, change)
      if (result.ok)
        ports.review({ revision: memory.revision, change: structuredClone(change) }, request)
      return result
    },
  })
  return () => {
    removePlan()
    removeQuery()
  }
}

export const preferenceCoverage = [
  'query',
  'set',
  'infer',
  'pause',
  'resume',
  'delete',
  'undo',
  'discard',
].map(action => ({
  requirement: 'MEM-01',
  action,
  ui: 'PreferenceEditor',
  ai: action === 'query' ? 'preferences.query' : action === 'discard' ? null : 'preferences.plan',
  cli: null,
  priority: 'P2',
  authorization: action === 'query' ? 'L0' : 'native-owner',
  gap: 'No external writes; local review required. CLI bridge not registered here.',
  test: 'preferences.test.js / agent::memory::tests',
}))
