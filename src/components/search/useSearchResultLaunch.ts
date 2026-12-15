import { useLayoutEffect, useRef } from 'react'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import { recordSearchResultRun } from '@/lib/search/api'
import type { BestMatchItem } from '@/lib/search/bestMatch'
import type { SearchSource } from '@/lib/search/scope'
import type { SearchDefaultFilter } from '@/lib/search/settings'

interface SearchResultLaunchOptions {
  keyword: string
  source: SearchSource
  filter: SearchDefaultFilter
  visible: boolean
  launchApp: (path: string) => Promise<void>
  recordCurrentSearch: () => Promise<void>
  recordShortcutLaunch: (id: string) => Promise<void>
  onSuccess: () => void
}

export function useSearchResultLaunch({
  keyword,
  source,
  filter,
  visible,
  launchApp,
  recordCurrentSearch,
  recordShortcutLaunch,
  onSuccess,
}: SearchResultLaunchOptions) {
  const toast = useToast()
  const currentLaunch = useRef<symbol | null>(null)

  useLayoutEffect(() => {
    return () => {
      currentLaunch.current = null
    }
  }, [keyword, source, filter, visible])

  const launchSearchItem = async (path: string, shortcutId?: string) => {
    const request = Symbol()
    currentLaunch.current = request
    try {
      await launchApp(path)
    } catch (error) {
      console.error('Failed to launch selected search item:', error)
      toast.error(translate('无法打开所选项目，请检查目标是否仍然可用。'), {
        key: 'launch-item',
        title: translate('启动失败'),
      })
      return
    }

    if (currentLaunch.current === request) onSuccess()
    if (shortcutId !== undefined) {
      void recordShortcutLaunch(shortcutId)
    } else {
      void recordCurrentSearch().catch(() => {})
      void recordSearchResultRun(path).catch(() => {})
    }
  }

  const activateBestMatch = (item: BestMatchItem) =>
    item.kind === 'shortcut'
      ? launchSearchItem(item.icon.path, item.icon.id)
      : launchSearchItem(item.hit.path)

  return { activateBestMatch, launchSearchItem }
}
