import type { WebSettings } from './settings'
import { createWebTask, type WebTask, type WebTaskInput } from './task'

/** Application-scoped host. Never construct a new task from a model call or a replayed window event. */
export function createWebHost(settings: WebSettings) {
  const open = new Map<
    string,
    { snapshot: string; task: Promise<WebTask>; abort: AbortController }
  >()
  const finished = new Set<string>()
  function begin(input: WebTaskInput) {
    const id = input.context.taskId
    if (!id || finished.has(id) || input.signal.aborted) throw Error('cancelled')
    const snapshot = JSON.stringify([
      input.context,
      input.sessionRef,
      input.purpose,
      input.noWeb,
      input.items,
      input.categories,
    ])
    const existing = open.get(id)
    if (existing) {
      if (existing.snapshot !== snapshot) {
        end(id)
        throw Error('conflict')
      }
      return existing.task
    }
    const abort = new AbortController()
    const signal = AbortSignal.any([input.signal, abort.signal])
    const task = createWebTask(settings, { ...input, signal })
    open.set(id, { snapshot, task, abort })
    signal.addEventListener('abort', () => end(id), { once: true })
    void task.catch(() => end(id))
    return task
  }
  function end(taskId: string) {
    const existing = open.get(taskId)
    if (!existing) return
    open.delete(taskId)
    finished.add(taskId)
    existing.abort.abort()
  }
  return { begin, end }
}
