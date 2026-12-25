import type { SettingKey } from '../contracts/index'
import { peekSetting } from '../../../lib/settingsStore'
import { applyAppearance } from '../../../lib/appearance'
import type { AppearanceProfile } from '../../../lib/appearancePresets'
import { appearanceFields } from './main'

const name = 'desktopgo.settings.committed.v1'
/** An invalidation, not a write request. Never put user settings or image data on this bus. */
export function notifySettings(keys: readonly SettingKey[]) {
  if (typeof BroadcastChannel === 'undefined') return
  const port = new BroadcastChannel(name)
  try {
    port.postMessage({ keys: [...new Set(keys)] })
  } finally {
    port.close()
  }
}
export function editing() {
  return (
    !!document.activeElement?.matches(
      'input, textarea, [contenteditable="true"], [role="slider"]'
    ) || !!document.querySelector('[role="dialog"][aria-modal="true"]')
  )
}
/** Coalesce overlapping deliveries. Handlers only update their own local state;
 * nothing here writes settings, dispatches another event, or accepts a value. */
export function subscribeSettings(
  keys: readonly SettingKey[],
  apply: (keys: SettingKey[], current: () => boolean) => Promise<void | false>,
  busy: () => boolean = editing
) {
  if (typeof BroadcastChannel === 'undefined') return
  const port = new BroadcastChannel(name)
  const pending = new Set<SettingKey>()
  let revision = 0,
    closed = false,
    timer: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    if (closed || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      if (closed) return
      if (busy()) {
        schedule()
        return
      }
      const ticket = revision
      const current = () => !closed && ticket === revision && !busy()
      void apply([...pending], current)
        .then(applied => {
          if (current() && applied !== false) pending.clear()
          else schedule()
        })
        .catch(() => {
          if (ticket === revision) pending.clear()
        })
    }, 80)
  }
  port.onmessage = ({ data }) => {
    if (closed || !Array.isArray(data?.keys)) return
    const relevant = keys.filter(k => data.keys.includes(k))
    if (!relevant.length) return
    for (const k of relevant) pending.add(k)
    revision++
    schedule()
  }
  return () => {
    closed = true
    clearTimeout(timer)
    port.close()
  }
}

export function subscribeAppearance(
  live: { current: AppearanceProfile },
  update: (next: AppearanceProfile) => void,
  automatic: (value: boolean) => void,
  busy: () => boolean,
  applyTheme?: (mode: AppearanceProfile['themeMode']) => void
) {
  const fields = Object.keys(appearanceFields) as (keyof typeof appearanceFields)[]
  return subscribeSettings(
    [...fields, 'autoExtractThemeColor', 'themeMode'],
    async (keys, current) => {
      const patch: Partial<AppearanceProfile> = {}
      const original = live.current
      for (const k of fields) {
        if (!keys.includes(k)) continue
        const value = await peekSetting(k)
        if (value === null) return
        Object.assign(patch, { [appearanceFields[k]]: value })
      }
      const auto = keys.includes('autoExtractThemeColor')
        ? await peekSetting('autoExtractThemeColor')
        : null
      const mode = keys.includes('themeMode') ? await peekSetting('themeMode') : null
      if (!current() || live.current !== original) return false
      if (auto !== null) automatic(auto)
      const repaint = Object.keys(patch).length > 0
      if (mode !== null && mode !== original.themeMode) {
        applyTheme?.(mode)
        patch.themeMode = mode
      }
      if (!Object.keys(patch).length) return
      const next = { ...original, ...patch }
      live.current = next
      update(next)
      if (repaint) applyAppearance(next)
    },
    () => editing() || busy()
  )
}
