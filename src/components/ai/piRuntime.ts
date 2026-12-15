import { invoke } from '@tauri-apps/api/core'
import type { AiAgentEvent } from './aiOrganizePanelModel'
import type { OrganizeSnapshot } from './organizePlan'
import { executePiAgent, type PiRun } from './piAgent'
import { piConnection } from './piTransport'

const runs = new Map<string, AbortController>()
const listeners = new Set<(event: AiAgentEvent) => void>()

export function listenPi(listener: (event: AiAgentEvent) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function cancelPi(requestId: string) {
  runs.get(requestId)?.abort()
}

export async function runPi(run: PiRun) {
  const controller = new AbortController()
  runs.set(run.requestId, controller)
  const abort = () => controller.abort()
  window.addEventListener('pagehide', abort)
  try {
    const snapshot: OrganizeSnapshot = run.test
      ? { scope: 'paged', icons: [], dock: [], version: '' }
      : await invoke('ai_layout_request', { action: 'snapshot', input: {} })
    const icons = snapshot.icons.map(({ key, name }) => ({ key, name }))
    const hints = run.test
      ? undefined
      : await invoke<{ categories: Record<string, string>; preferences?: string }>(
          'ai_preferences',
          { icons }
        )
    for (const icon of snapshot.icons) icon.category = hints?.categories[icon.key]
    const result = await executePiAgent({
      ...run,
      ...piConnection(run.config),
      snapshot,
      preferences: hints?.preferences,
      emit: event => listeners.forEach(listener => listener(event)),
      signal: controller.signal,
    })
    if (result.groups.length) {
      await invoke('ai_record_draft', {
        draft: {
          runId: run.requestId,
          model: run.config.model,
          customPrompt: run.config.customPrompt,
          icons,
          result: { groups: result.groups, leftover: result.leftover },
        },
      }).catch(error => console.warn('Could not record draft', error))
    }
    controller.signal.throwIfAborted()
    return result
  } catch (error) {
    if (controller.signal.aborted) throw '已停止生成。'
    throw error
  } finally {
    runs.delete(run.requestId)
    window.removeEventListener('pagehide', abort)
  }
}
