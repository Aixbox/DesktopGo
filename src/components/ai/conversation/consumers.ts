import { listenInventory } from './inventory'
import type { DesktopConsumers } from '../effects/desktop'
import { publicValue } from '../settings/query'
import { settingKeys } from '../settings/catalog'
import type { SettingKey } from '../contracts'

const channel = 'desktopgo.assistant.consumers.v1'
const iconKeys = [
  'iconSize',
  'iconCornerRadius',
  'iconOpacity',
  'titleLineCount',
  'launchpadGridViewMode',
  'dockEnabled',
  'iconContextMenuMode',
] as const
const iconKey = (key: SettingKey): key is (typeof iconKeys)[number] => iconKeys.some(k => k === key)
type Store = Pick<
  ReturnType<typeof import('../../../stores/iconStore').useIconStore.getState>,
  (typeof iconKeys)[number] | 'hydrateSettings'
>

// The rendered preview is a projection, not an acknowledgement. Read only the mounted
// consumer. Refresh is separate and is called by W05 only after a guarded write.
export function mainConsumers(
  get: () => Store,
  preview: () => boolean,
  active: () => boolean
): DesktopConsumers {
  async function formal() {
    // Tauri clear and BroadcastChannel requests do not share ordering.
    const deadline = Date.now() + 1200
    while (active() && preview() && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 25))
    if (!active() || preview()) throw new Error('unavailable')
  }
  return {
    async effective(key) {
      await formal()
      if (iconKey(key)) return get()[key]
      if (key === 'themeMode') return (await import('../../../lib/theme')).observedThemeMode()
      return undefined
    },
    async refresh(keys) {
      await formal()
      if (keys.some(iconKey)) await get().hydrateSettings()
      if (keys.includes('themeMode')) {
        const { applyTheme } = await import('../../../lib/theme')
        const saved = await (await import('../../../lib/settingsStore')).peekSetting('themeMode')
        if (!saved) throw new Error('missing')
        await formal()
        applyTheme(saved)
      }
      await formal()
    },
  }
}
export function mountAssistantConsumers(preview: () => boolean) {
  let active = true,
    stop: (() => void) | undefined
  void Promise.all([import('../../../stores/iconStore'), import('../effects/main')])
    .then(([{ useIconStore }, { extendMainConsumers }]) => {
      if (active) {
        const offLibrary = listenInventory(useIconStore.getState, useIconStore.subscribe)
        const base = mainConsumers(useIconStore.getState, preview, () => active)
        const offValues = listenAssistantConsumers(
          afterPreview(
            extendMainConsumers(base, () => active && !preview()),
            preview,
            () => active
          )
        )
        stop = () => {
          offLibrary()
          offValues()
        }
      }
    })
    .catch(() => {
      /* unavailable: never acknowledge a missing consumer */
    })
  return () => {
    active = false
    stop?.()
  }
}
// Clear travels via Tauri, not this channel. Wait outside W05's synchronous
// formal guard, including for fields that bypass the W08 base consumer.
export function afterPreview(
  values: DesktopConsumers,
  preview: () => boolean,
  active: () => boolean
): DesktopConsumers {
  async function wait() {
    const deadline = Date.now() + 1200
    while (active() && preview() && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 20))
    if (!active() || preview()) throw Error('unavailable')
  }
  return {
    async effective(key) {
      await wait()
      return values.effective(key)
    },
    async refresh(keys) {
      await wait()
      await values.refresh(keys)
    },
  }
}
// Main-window hook. No value is accepted from the caller: refresh only reloads from storage.
export function listenAssistantConsumers(consumers: DesktopConsumers) {
  const port = new BroadcastChannel(channel)
  let live = true
  const seen = new Set<string>()
  port.onmessage = async ({ data }) => {
    if (
      !live ||
      !data ||
      typeof data.id !== 'string' ||
      seen.has(data.id) ||
      typeof data.refresh !== 'boolean' ||
      !Array.isArray(data.keys) ||
      !data.keys.length ||
      !data.keys.every((key: SettingKey) => settingKeys.includes(key))
    )
      return
    seen.add(data.id)
    if (seen.size > 512) seen.delete(seen.values().next().value!)
    const keys: SettingKey[] = data.keys
    try {
      if (data.refresh) await consumers.refresh(keys)
      const observed = data.refresh ? null : await consumers.effective(keys[0])
      const proof =
        observed && typeof observed === 'object' && 'resourceId' in observed
          ? observed.resourceId
          : null
      const value = data.refresh
        ? null
        : keys[0] === 'launchpadBackgroundImage' &&
            typeof proof === 'string' &&
            /^render:[a-f0-9]{64}$/.test(proof)
          ? { resourceId: proof }
          : publicValue(keys[0], observed)
      if (live) port.postMessage({ id: data.id, value, ok: data.refresh || value !== null })
    } catch {
      if (live) port.postMessage({ id: data.id, ok: false })
    }
  }
  return () => {
    live = false
    port.onmessage = null
    port.close()
  }
}
function request(keys: readonly SettingKey[], refresh = false) {
  return new Promise<unknown>((resolve, reject) => {
    const port = new BroadcastChannel(channel),
      id = crypto.randomUUID()
    const finish = (ok: boolean, value?: unknown) => {
      clearTimeout(timer)
      port.close()
      if (ok) resolve(value)
      else reject(new Error('unavailable'))
    }
    const timer = setTimeout(() => finish(false), 3500)
    port.onmessage = ({ data }) => {
      if (data?.id === id) finish(data.ok === true, data.value)
    }
    port.postMessage({ keys, id, refresh })
  })
}
export const assistantConsumers: DesktopConsumers = {
  effective: key => request([key]),
  async refresh(keys) {
    await request(keys, true)
  },
}
