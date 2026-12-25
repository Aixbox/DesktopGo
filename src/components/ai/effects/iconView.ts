import type { IconManagerViewMode } from '../../../types/index'
import { isIconManagerViewMode } from '../../../lib/iconManager'
import { peekSetting } from '../../../lib/settingsStore'

// Only the mounted Icon Manager answers. No inventory data, search query,
// visibility filter, access token, or requested setting value enters this channel.
const channel = 'desktopgo.settings.icon-manager-view.v1'
type Operation = 'observe' | 'refresh'
type Read = () => { mode: IconManagerViewMode; generation: number } | null
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)

export function listenIconView(committed: Read, render: (mode: IconManagerViewMode) => void) {
  if (typeof BroadcastChannel === 'undefined') return
  const port = new BroadcastChannel(channel)
  const instance = crypto.randomUUID()
  let closed = false,
    refreshRevision = 0
  const seen = new Set<string>()
  port.onmessage = async ({ data }) => {
    if (
      closed ||
      !id(data?.request) ||
      seen.has(data.request) ||
      (data.op !== 'observe' && data.op !== 'refresh') ||
      (data.instance !== null && data.instance !== instance)
    )
      return
    seen.add(data.request)
    if (seen.size > 256) seen.delete(seen.values().next().value!)
    const reply = (mode: IconManagerViewMode | null) => {
      if (!closed) port.postMessage({ response: data.request, instance, mode })
    }
    const before = committed()
    if (!before || data.op === 'observe') return reply(before?.mode ?? null)
    // No blind refresh or value injection. Re-read only the committed preference
    // after a host write, then wait for React's layout effect to acknowledge it.
    if (data.instance !== instance) return reply(null)
    const revision = ++refreshRevision
    const valid = () =>
      !closed && refreshRevision === revision && committed()?.generation === before.generation
    try {
      const mode = await peekSetting('iconManagerViewMode')
      if (mode === null || !valid()) return reply(null)
      if (committed()?.mode !== mode) render(mode)
      const deadline = Date.now() + 900
      while (valid() && committed()?.mode !== mode && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 16))
      reply(valid() && committed()?.mode === mode ? mode : null)
    } catch {
      reply(null)
    }
  }
  return () => {
    closed = true
    port.close()
  }
}

/** One client per settings baseline. A remounted panel cannot inherit a pending
 * confirmation; a new snapshot/host must observe the new instance. */
export function createIconViewClient() {
  let instance: string | null = null
  function request(op: Operation): Promise<IconManagerViewMode | null> {
    if (typeof BroadcastChannel === 'undefined' || (op === 'refresh' && !instance))
      return Promise.resolve(null)
    return new Promise(resolve => {
      const port = new BroadcastChannel(channel)
      const request = crypto.randomUUID()
      const finish = (mode: IconManagerViewMode | null) => {
        clearTimeout(timer)
        port.close()
        resolve(mode)
      }
      const timer = setTimeout(() => finish(null), op === 'observe' ? 450 : 1500)
      port.onmessage = ({ data }) => {
        if (
          data?.response !== request ||
          !id(data.instance) ||
          (instance && data.instance !== instance)
        )
          return
        if (!isIconManagerViewMode(data.mode)) return finish(null)
        instance = data.instance
        finish(data.mode)
      }
      port.postMessage({ request, op, instance })
    })
  }
  return { observe: () => request('observe'), refresh: () => request('refresh') }
}
