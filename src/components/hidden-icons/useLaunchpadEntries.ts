import { useEffect, useMemo, useState } from 'react'
import { getSetting, onSettingChange } from '@/lib/settingsStore'
import { translate } from '@/lib/i18n'
import { withHiddenEntry } from '@/lib/hiddenIcons'
import type { DesktopIcon, AppLanguage } from '@/types'

export function useLaunchpadEntries(icons: DesktopIcon[], language: AppLanguage) {
  const [enabled, setEnabled] = useState<boolean>()
  useEffect(() => {
    let active = true
    const stop = onSettingChange('showHiddenIconsEntry', setEnabled)
    void getSetting('showHiddenIconsEntry')
      .then(value => {
        if (active) setEnabled(current => current ?? value)
      })
      .catch(() => {
        if (active) setEnabled(false)
      })
    return () => {
      active = false
      void stop.then(dispose => dispose()).catch(() => {})
    }
  }, [])
  const entries = useMemo(
    () => (enabled ? withHiddenEntry(icons, translate('隐藏图标', undefined, language)) : icons),
    [enabled, icons, language]
  )
  return { entries, pending: enabled === undefined }
}
