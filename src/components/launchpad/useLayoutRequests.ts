import { useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useIconStore } from '@/stores/iconStore'
import { translate } from '@/lib/i18n'
import type { LayoutRequest } from '../ai/organizeService'

export function useLayoutRequests(blocked: boolean, refresh: () => void) {
  const busy = useRef(false)
  const locked = useRef(blocked)
  useEffect(() => {
    locked.current = blocked
  }, [blocked])
  useEffect(() => {
    const unlisten = getCurrentWindow().listen<LayoutRequest>(
      'desktopgo:layout-request',
      async event => {
        const request = event.payload
        const reply = (output: unknown, error?: string) =>
          invoke('complete_layout_request', { id: request.id, output, error })
        if (
          busy.current ||
          locked.current ||
          document.querySelector('[data-icon-dragging="true"]')
        ) {
          return reply(null, '启动台正在编辑布局，请稍后重试。')
        }
        busy.current = true
        try {
          const { organize } = await import('../ai/organizeService')
          await useIconStore.getState().fetchIcons('ifChanged')
          const { error, loading } = useIconStore.getState()
          if (error || loading) throw new Error(error || '正在加载图标，请稍后重试。')
          const result = await organize(request, {
            current: () => {
              if (locked.current || document.querySelector('[data-icon-dragging="true"]')) {
                throw new Error('启动台正在编辑布局，请稍后重试。')
              }
              return useIconStore.getState()
            },
            defaultScrollGroupName: index => translate('网格 {index}', { index: index + 1 }),
            refresh: () => {
              refresh()
              void useIconStore.getState().fetchIcons('ifChanged')
            },
          })
          await reply(result)
        } catch (error) {
          await reply(null, String(error))
        } finally {
          busy.current = false
        }
      }
    )
    return () => {
      void unlisten.then(dispose => dispose())
    }
  }, [refresh])
}
