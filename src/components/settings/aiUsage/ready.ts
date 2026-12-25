import { loadAiOrganizeSessions } from '../../../lib/aiOrganizeSessions'
import { usagePort } from '../../../lib/aiUsage/index'
import type { UsageFilter, UsagePort } from '../../ai/contracts'
import type { runPi } from '../../ai/piRuntime'
import { reminderMessage } from './format'
import type { Text } from './messages'

// One barrier per WebView. W07 owns the cross-window lock and the durable import flag.
// Failed attempts release the barrier, but never open the gate to a live write.
export function createUsageAccess(port = usagePort, read = loadAiOrganizeSessions) {
  let pending: Promise<boolean> | undefined
  function ready(): Promise<boolean> {
    pending ??= port.importHistory(read).then(
      result => {
        if (!result.ok) pending = undefined
        return result.ok
      },
      () => {
        pending = undefined
        return false
      }
    )
    return pending
  }
  async function load(filter: UsageFilter) {
    if (!(await ready())) return { ok: false, reason: 'unavailable' } as const
    return port.load(filter)
  }
  return { ready, load, port }
}
export const usageAccess = createUsageAccess()

export class UsageInitializationError extends Error {}

type Feedback = { info(message: string): unknown; error(message: string): unknown }
// Both W01 and W06 await their event sinks before returning. Drain reminders only
// after the final writes (also on cancellation/failure), never on a report read.
export async function withConnectionUsage<T>(
  run: (sink: UsagePort) => Promise<T>,
  t: Text,
  feedback: Feedback,
  access = usageAccess
) {
  if (!(await access.ready())) throw new UsageInitializationError(t('用量初始化失败，请重试。'))
  const { port } = access
  let saved = false,
    failed = false
  try {
    return await run({
      load: access.load,
      clear: port.clear,
      async record(event) {
        const result = await port.record(event)
        if (result.ok) saved = true
        else failed = true
        return result
      },
    })
  } finally {
    if (failed) feedback.error(t('部分用量未能保存。'))
    if (saved) {
      const notices = await port.takeReminders()
      if (notices.ok) for (const alert of notices.value) feedback.info(reminderMessage(alert, t))
      else feedback.error(t('无法读取用量提醒。'))
    }
  }
}

export function testModelConnection(
  run: typeof runPi,
  requestId: string,
  config: Parameters<typeof runPi>[0]['config'],
  t: Text,
  feedback: Feedback,
  access = usageAccess
) {
  return withConnectionUsage(
    sink =>
      run({
        requestId,
        config,
        test: true,
        taskType: 'connection',
        onUsage: sink.record,
        messages: [{ role: 'user', content: '请简短回复：连接成功' }],
      }),
    t,
    feedback,
    access
  )
}
