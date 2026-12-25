import { invoke } from '@tauri-apps/api/core'

export const preferenceTopics = [
  'grouping',
  'dock',
  'sidebar',
  'folders',
  'layout',
  'icons',
  'settings',
  'theme',
  'widgets',
  'search',
  'categories',
] as const
export type PreferenceTopic = (typeof preferenceTopics)[number]
export type PreferenceChoice = 'prefer' | 'avoid' | 'sidebar' | 'folders' | 'protect'
export interface PreferenceRule {
  topic: PreferenceTopic
  choice: PreferenceChoice
  origin: 'user' | 'inferred'
  paused: boolean
  at: number
  /** Local-only annotation. Never spread a Rule into tool output. */
  note: string
}
export type PreferenceChange = { topic: PreferenceTopic } & (
  | { op: 'set'; choice: PreferenceChoice; note: string }
  | { op: 'infer'; choice: Exclude<PreferenceChoice, 'protect'> }
  | { op: 'pause' | 'resume' | 'delete' | 'undo' | 'discard' }
)
export interface PreferencePolicy {
  revision: number
  entries: Omit<PreferenceRule, 'note' | 'at'>[]
  hasLegacyRules: boolean
  deleted: PreferenceTopic[]
  undoTopic: PreferenceTopic | null
}

export function readPreferencePolicy() {
  return invoke<PreferencePolicy>('ai_memory', { action: 'policy', value: '' })
}

export interface AgentMemory extends PreferencePolicy {
  rules: string[]
  runs: Array<{ id: string; applied: boolean; at: number; folders: string[] }>
  entries: PreferenceRule[]
}

export function agentMemory(action: 'read' | 'rules' | 'forget' | 'clear' = 'read', value = '') {
  return invoke<AgentMemory>('ai_memory', { action, value })
}

/** Trusted local editor only. Rust rechecks the revision after native confirmation. */
export function changePreference(revision: number, change: PreferenceChange) {
  return invoke<AgentMemory>('ai_memory', {
    action: 'preference',
    value: JSON.stringify({ revision, change }),
  })
}
