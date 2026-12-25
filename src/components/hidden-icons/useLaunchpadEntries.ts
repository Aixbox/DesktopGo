import { useEffect, useMemo, useState } from 'react'
import { getSetting, onSettingChange, type SettingValueMap } from '@/lib/settingsStore'
import { translate } from '@/lib/i18n'
import { withHiddenEntry } from '@/lib/hiddenIcons'
import { useToast } from '../ui/toast'
import { publishEntries } from '../ai/effects/policies'
import type { DesktopIcon, AppLanguage } from '@/types'

type EntrySetting = 'showHiddenIconsEntry' | 'hiddenIconsEntryAppearance' | 'drawerModeEnabled'

function useEntrySetting<K extends EntrySetting>(key: K) {
  const [value, setValue] = useState<SettingValueMap[K]>()
  const [failed, setFailed] = useState(false)
  const toast = useToast()
  useEffect(() => {
    let active = true
    const stop = onSettingChange(key, next => {
      if (active) setValue(next)
    })
    // Subscribe before reading. An event received during the read takes precedence.
    void stop
      .catch(() => {})
      .then(() => getSetting(key))
      .then(initial => {
        if (active) setValue(current => current ?? initial)
      })
      .catch(() => {
        if (!active) return
        setFailed(true)
        toast.error(translate('无法读取启动台入口设置。'))
      })
    return () => {
      active = false
      void stop.then(dispose => dispose()).catch(() => {})
    }
  }, [key, toast])
  return { value, pending: !failed && value === undefined, setValue }
}

export function useHiddenEntryVisibility() {
  return useEntrySetting('showHiddenIconsEntry')
}

export function useDrawerMode() {
  return useEntrySetting('drawerModeEnabled')
}

export function useLaunchpadEntries(icons: DesktopIcon[], language: AppLanguage) {
  const { value: enabled, pending } = useHiddenEntryVisibility()
  const { value: drawerModeEnabled } = useDrawerMode()
  useEffect(
    () => publishEntries({ drawerModeEnabled, showHiddenIconsEntry: enabled }),
    [drawerModeEnabled, enabled]
  )
  const { value: appearance, pending: loadingAppearance } = useEntrySetting(
    'hiddenIconsEntryAppearance'
  )
  const entries = useMemo(
    () =>
      enabled
        ? withHiddenEntry(icons, translate('隐藏图标', undefined, language), appearance)
        : icons,
    [enabled, icons, language, appearance]
  )
  return {
    entries,
    drawerModeEnabled: drawerModeEnabled ?? false,
    appearance: appearance ?? {},
    pending: pending || (!!enabled && loadingAppearance),
  }
}
