import type { SettingKey } from '../../ai/contracts'
import { categories, settingKeys, type Category } from '../../ai/settings/catalog'

// An entry hint, never a grant. W08 resolves IDs again against the active snapshot.
export type SettingsHint = { source: 'settings' } & (
  | { kind: 'item'; key: SettingKey }
  | { kind: 'category'; category: Exclude<Category, 'internal'> }
)
const channel = 'desktopgo:settings-entry:v1'
export function listenSettingsEntry(receive: (hint: SettingsHint) => void) {
  const bus = new BroadcastChannel(channel)
  const seen = new Set<string>()
  bus.onmessage = ({ data }) => {
    if (!data || typeof data.id !== 'string' || data.hint?.source !== 'settings') return
    const { kind, key, category } = data.hint
    let hint: SettingsHint
    if (kind === 'item' && settingKeys.includes(key)) hint = { source: 'settings', kind, key }
    else if (
      kind === 'category' &&
      typeof category === 'string' &&
      category !== 'internal' &&
      Object.prototype.hasOwnProperty.call(categories, category)
    )
      hint = { source: 'settings', kind, category: category as Exclude<Category, 'internal'> }
    else return
    if (!seen.has(data.id)) {
      seen.add(data.id)
      receive(hint)
    }
    bus.postMessage({ received: data.id })
  }
  bus.postMessage({ ready: true })
  return () => bus.close()
}

export async function openSettingsEntry(hint: SettingsHint, open: () => Promise<void>) {
  const bus = new BroadcastChannel(channel)
  const id = crypto.randomUUID()
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await open()
    return await new Promise<boolean>(resolve => {
      timeout = setTimeout(() => resolve(false), 10000)
      bus.onmessage = ({ data }) => {
        if (data?.received === id) resolve(true)
        else if (data?.ready) bus.postMessage({ id, hint })
      }
      bus.postMessage({ id, hint })
    })
  } finally {
    clearTimeout(timeout)
    bus.close()
  }
}
