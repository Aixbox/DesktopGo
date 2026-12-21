import { useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { translate } from '@/lib/i18n'
import {
  getLaunchpadShortcutStatus,
  openShortcutSettings,
  takeLaunchpadShortcutNotice,
  type LaunchpadShortcutStatus,
} from '@/lib/launchpadShortcut'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'
import { formatShortcutForDisplay } from '@/components/settings/shortcut'
import { useToast } from '@/components/ui/toast'

function noticeMessage({ active, unavailable }: LaunchpadShortcutStatus) {
  const keys = unavailable.map(key => formatShortcutForDisplay(key.slice(0, 80))).join(' / ')
  return active
    ? translate(
        '{keys} 无法使用，可能已被占用。本次可用 {active}，请在“设置 → 快捷键与焦点”中修改。',
        {
          keys,
          active: formatShortcutForDisplay(active),
        }
      )
    : translate(
        '{keys} 无法使用，可能已被占用。可点击托盘图标打开启动台，在“设置 → 快捷键与焦点”中修改。',
        { keys }
      )
}

export function useLaunchpadShortcutNotice() {
  const toast = useToast()
  useEffect(() => {
    let stopped = false
    let noticeId: string | undefined
    const stops: Array<() => void> = []
    const main = getCurrentWindow()
    const stop = () => {
      if (stopped) return
      stopped = true
      stops.splice(0).forEach(unlisten => unlisten())
      if (noticeId) toast.dismissToast(noticeId)
    }
    const openSettings = () => {
      void openShortcutSettings().catch(error => {
        console.error('Failed to open shortcut settings:', error)
        toast.error(translate('无法打开设置窗口，请重试。'))
      })
    }
    const show = async () => {
      if (stopped || noticeId) return
      try {
        const notice = await takeLaunchpadShortcutNotice()
        if (!notice || stopped) return
        noticeId = toast.error(noticeMessage(notice), {
          key: 'launchpad-shortcut-unavailable',
          title: translate('启动台快捷键未生效'),
          duration: 0,
          action: { label: translate('修改快捷键'), onClick: openSettings },
        })
      } catch (error) {
        console.error('Failed to read shortcut notice:', error)
      }
    }

    // 不阻塞前端就绪。先订阅再检查可见性，覆盖主窗口在监听完成前就已显示的情况。
    const listen = async (registration: Promise<() => void>) => {
      try {
        const unlisten = await registration
        if (stopped) unlisten()
        else stops.push(unlisten)
      } catch (error) {
        console.error('Failed to listen for shortcut changes:', error)
      }
    }
    void getLaunchpadShortcutStatus()
      .catch(error => console.error('Failed to read launchpad shortcut status:', error))
      .then(async status => {
        if (stopped || status?.unavailable.length === 0) return
        await Promise.all([
          listen(main.listen('desktopgo:launchpad-shortcut-restored', stop)),
          listen(main.listen(LAUNCHPAD_SHOWN_EVENT, show)),
          listen(
            main.onFocusChanged(({ payload }) => {
              if (payload) void show()
            })
          ),
        ])
        await show()
      })
    return stop
  }, [toast])
}
