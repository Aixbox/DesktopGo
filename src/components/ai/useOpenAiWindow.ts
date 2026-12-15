import { useCallback, useRef } from 'react'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '@/lib/i18n'
import { useToast } from '../ui/toast'

export function useOpenAiWindow() {
  const toast = useToast()
  const opening = useRef(false)
  return useCallback(async () => {
    if (opening.current) return
    opening.current = true
    try {
      const existing = await WebviewWindow.getByLabel('ai')
      if (!existing) {
        await invoke('create_ai_window', {
          title: `DesktopGo · ${translate('AI 智能整理')}`,
        })
        return
      }
      await existing.unminimize()
      await existing.show()
      await invoke('activate_window', { label: 'ai' })
    } catch (error) {
      console.error('Failed to open AI window:', error)
      toast.error(translate('无法打开 AI 对话窗口，请重试。'))
    } finally {
      opening.current = false
    }
  }, [toast])
}
