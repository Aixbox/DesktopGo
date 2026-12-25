import type { Agent } from '@earendil-works/pi-agent-core'
import type { Clarification } from '../contracts'
import type { PiBinding } from './catalog'
import type { Observers } from './events'
import { publicValue } from './privacy'

export interface PiControl {
  steer(id: string, text: string, excludeIds: string[]): boolean
  followUp(id: string, text: string): boolean
  cancelQueued(id: string): boolean
  revoke(): void
  clarify(question: Clarification): boolean
}
interface ControlOptions extends Observers {
  binding?: PiBinding
  signal: AbortSignal
  taskId: string
  queuedIds?: readonly string[]
  startFollowUp: () => string
  invalidate: () => void
  abort: () => void
}
export function attachControls(agent: Agent, options: ControlOptions) {
  const { taskId, binding, signal } = options
  const seen = new Set(options.queuedIds)
  const queue = new Map<string, { role: 'user'; content: string; timestamp: number }>()
  let closed = false
  const available = (id: string) => !closed && !signal.aborted && !!id && !seen.has(id)
  const notify = (id: string, state: 'queued' | 'started' | 'cancelled' | 'steered') =>
    options.onEvent?.({ kind: 'queue', taskId, id, state })
  const stop = () => {
    closed = true
    agent.clearAllQueues()
    agent.state.tools = []
    for (const id of queue.keys()) notify(id, 'cancelled')
    queue.clear()
  }
  const control: PiControl = {
    steer(id, text, excludeIds) {
      if (!available(id) || !text.trim() || (excludeIds.length && !binding)) return false
      seen.add(id)
      if (binding) {
        const { context } = binding
        const blocked = new Set([...context.scope.protectedIds, ...excludeIds])
        context.scope = {
          ...context.scope,
          allowedIds: context.scope.allowedIds.filter(i => !blocked.has(i)),
          protectedIds: [...blocked],
        }
        context.selectedIds = context.selectedIds.filter(i => !blocked.has(i))
      }
      options.invalidate()
      try {
        if (binding) binding.restrict?.(structuredClone(binding.context))
      } catch {
        control.revoke()
        return false
      }
      agent.steer({ role: 'user', content: text, timestamp: Date.now() })
      notify(id, 'steered')
      return true
    },
    followUp(id, text) {
      if (!available(id) || !text.trim()) return false
      seen.add(id)
      const message = { role: 'user' as const, content: text, timestamp: Date.now() }
      queue.set(id, message)
      agent.followUp(message)
      notify(id, 'queued')
      return true
    },
    cancelQueued(id) {
      if (!queue.delete(id)) return false
      agent.clearFollowUpQueue()
      for (const message of queue.values()) agent.followUp(message)
      notify(id, 'cancelled')
      return true
    },
    revoke() {
      if (closed) return
      stop()
      options.invalidate()
      options.abort()
    },
    clarify(question) {
      if (!binding || !available(question.questionId) || question.taskId !== taskId) return false
      const { scope } = binding.context
      if (
        !question.candidateIds.every(i => scope.allowedIds.includes(i)) ||
        !publicValue(question, scope.protectedIds)
      )
        return false
      seen.add(question.questionId)
      options.onEvent?.({ kind: 'clarify', taskId, question: structuredClone(question) })
      return true
    },
  }
  agent.subscribe(event => {
    if (event.type !== 'message_start') return
    for (const [id, message] of queue)
      if (event.message === message) {
        queue.delete(id)
        if (signal.aborted || closed) break
        const usageTaskId = options.startFollowUp()
        options.onEvent?.({ kind: 'queue', taskId, id, state: 'started', usageTaskId })
        break
      }
  })
  signal.addEventListener('abort', stop, { once: true })
  return {
    control,
    close: () => {
      signal.removeEventListener('abort', stop)
      stop()
    },
  }
}
