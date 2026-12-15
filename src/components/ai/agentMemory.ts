import { invoke } from '@tauri-apps/api/core'

export interface AgentMemory {
  rules: string[]
  runs: Array<{ id: string; applied: boolean; at: number; folders: string[] }>
}

export function agentMemory(action: 'read' | 'rules' | 'forget' | 'clear' = 'read', value = '') {
  return invoke<AgentMemory>('ai_memory', { action, value })
}
