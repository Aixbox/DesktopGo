import { invoke } from '@tauri-apps/api/core'
import type { AiAgentEvent } from './aiOrganizePanelModel'
import { requireVersion, type OrganizeSnapshot } from './organizePlan'
import { executePiAgent, type PiRun } from './piAgent'
import { piConnection } from './piTransport'
import { checkDraft } from './draftLayout'
import type { PiControl } from './runtime/controls'
import { assertPublicSnapshot } from './runtime/privacy'
import type { UsageEvent } from './contracts'
import type { RuntimeEvent } from './runtime/events'
export { createPiHost } from './runtime/catalog'
export type { PiBinding } from './runtime/catalog'
export type { PiContinuation, ContinuationInput } from './runtime/continuation'
export type { PiControl } from './runtime/controls'
export type { RuntimeEvent } from './runtime/events'

const controls = new Map<string, PiControl>()
const observers = new Set<(event: RuntimeEvent) => void>()
const meters = new Set<(event: UsageEvent) => unknown>()
export const piControl = (requestId: string) => controls.get(requestId)
export function listenPiRuntime(listener: (event: RuntimeEvent) => void) {
  observers.add(listener)
  return () => {
    observers.delete(listener)
  }
}
export function listenPiUsage(record: (event: UsageEvent) => unknown) {
  meters.add(record)
  return () => {
    meters.delete(record)
  }
}

const runs = new Map<string, AbortController>()
const activeTasks = new Set<string>()
const listeners = new Set<(event: AiAgentEvent) => void>()

export function listenPi(listener: (event: AiAgentEvent) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function cancelPi(requestId: string) {
  runs.get(requestId)?.abort(new Error('已停止生成。'))
}

async function readSnapshot(run: PiRun) {
  const snapshot = await invoke<OrganizeSnapshot>('ai_layout_request', {
    action: 'snapshot',
    input: { previewId: run.previewId, snapshotId: run.snapshotId },
  })
  assertPublicSnapshot(snapshot)
  if (run.draft && !snapshot.previewId) {
    requireVersion(snapshot, run.draft.version)
    for (const website of run.draft.websites) {
      if (snapshot.websiteKeys?.[website.url]) continue
      snapshot.icons.push({
        key: `preview-website-${snapshot.icons.length}`,
        name: website.display_name,
        item_type: 'website',
        target_leaf: '',
      })
    }
    checkDraft(
      run.draft.layout,
      snapshot.icons.map(icon => icon.key)
    )
    snapshot.layout = run.draft.layout
    snapshot.websites = run.draft.websites
    snapshot.dock = run.draft.layout.dockKeys
  }
  if (run.runtime) return snapshot
  const icons = snapshot.icons.map(({ key, name }) => ({ key, name }))
  const hints = await invoke<{ categories: Record<string, string>; preferences?: string }>(
    'ai_preferences',
    { icons }
  )
  for (const icon of snapshot.icons) icon.category = hints.categories[icon.key]
  snapshot.preferences = hints.preferences
  return snapshot
}

function interruptible<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export async function runPi(run: PiRun, controller = new AbortController()) {
  const taskId = run.runtime?.context.taskId ?? run.requestId
  if (runs.has(run.requestId) || activeTasks.has(taskId)) throw new Error('任务正在运行。')
  runs.set(run.requestId, controller)
  activeTasks.add(taskId)
  const abort = () => cancelPi(run.requestId)
  window.addEventListener('pagehide', abort)
  const { signal } = controller
  let snapshot: OrganizeSnapshot | undefined
  try {
    signal.throwIfAborted()
    const result = await executePiAgent({
      ...run,
      ...piConnection(run.config),
      onControl(control) {
        controls.set(run.requestId, control)
        run.onControl?.(control)
      },
      onEvent(event) {
        run.onEvent?.(event)
        observers.forEach(fn => fn(event))
      },
      onUsage: event =>
        Promise.allSettled(
          [...new Set([...meters, ...(run.onUsage ? [run.onUsage] : [])])].map(async fn =>
            fn(event)
          )
        ),
      loadSnapshot: async () => (snapshot ??= await interruptible(readSnapshot(run), signal)),
      emit: event => listeners.forEach(listener => listener(event)),
      signal,
    })
    controls.delete(run.requestId)
    if (!run.runtime && snapshot && result.draft && !signal.aborted) {
      await interruptible(
        invoke('ai_record_draft', {
          draft: {
            runId: run.requestId,
            model: run.config.model,
            customPrompt: run.config.customPrompt,
            icons: snapshot.icons.map(({ key, name }) => ({ key, name })),
            result: { groups: result.groups, leftover: result.leftover },
          },
        }),
        signal
      ).catch(() => console.warn('Could not record draft'))
    }
    return result
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw error
  } finally {
    controls.delete(run.requestId)
    runs.delete(run.requestId)
    activeTasks.delete(taskId)
    window.removeEventListener('pagehide', abort)
  }
}
