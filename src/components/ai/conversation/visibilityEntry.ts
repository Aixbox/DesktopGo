import { openAssistantSetting } from '../../settings/aiUsage/navigation'
import { ensure, unwrap } from '../plans/journal'
import { checkPreferenceWrite } from '../preferences/index'

const channel = 'desktopgo:personal-visibility:v1'
export type Picker = {
  ids: string[]
  version: string
  id: string
  signal: AbortSignal
  revision: number
}
// Only visible IDs travel to Settings. The native PIN grant is window-bound;
// neither the private selection nor its approval ever travels back to chat.
export async function openPersonalPicker(
  ids: string[],
  version: string,
  signal: AbortSignal,
  revision: number
) {
  unwrap(
    await checkPreferenceWrite(revision, [{ id: 'resources.visibility.picker', topics: ['icons'] }])
  )
  signal.throwIfAborted()
  const id = crypto.randomUUID(),
    port = new BroadcastChannel(channel)
  const stop = () => {
    port.postMessage({ stop: id })
    port.close()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    await openAssistantSetting({ page: 'setting', key: 'iconManagerViewMode' })
    signal.throwIfAborted()
    const accepted = await new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => resolve(false), 10000)
      const send = () => port.postMessage({ id, ids, version, revision })
      port.onmessage = ({ data }) => {
        if (data?.ready) send()
        if (data?.accepted === id) {
          clearTimeout(timeout)
          port.onmessage = null
          resolve(true)
        }
      }
      send()
    })
    ensure(accepted, 'unavailable')
  } catch (e) {
    signal.removeEventListener('abort', stop)
    if (!signal.aborted) stop()
    throw e
  }
}
export function listenPersonalPicker(show: (p: Picker | null) => void) {
  const port = new BroadcastChannel(channel)
  let current: AbortController | undefined,
    id = ''
  port.onmessage = ({ data }) => {
    if (data?.stop && data.stop === id) {
      current?.abort()
      show(null)
      return
    }
    if (
      typeof data?.id !== 'string' ||
      !Number.isSafeInteger(data.revision) ||
      !Array.isArray(data.ids) ||
      data.ids.some((s: unknown) => typeof s !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(s)) ||
      !/^[a-f0-9]{64}$/.test(data.version)
    )
      return
    if (id !== data.id) {
      current?.abort()
      current = new AbortController()
      id = data.id
      show({
        ids: data.ids,
        version: data.version,
        id,
        signal: current.signal,
        revision: data.revision,
      })
    }
    port.postMessage({ accepted: id })
  }
  port.postMessage({ ready: true })
  return () => {
    current?.abort()
    port.close()
  }
}
