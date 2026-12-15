import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useIconStore } from '@/stores/iconStore'
import { translate } from '@/lib/i18n'
import type { LaunchpadPreview, LayoutRequest } from '../ai/organizeService'

export function useLayoutRequests(
  blocked: boolean,
  refresh: () => void,
  beforePreview: () => void
) {
  const busy = useRef(false)
  const locked = useRef(blocked)
  const [preview, setPreview] = useState<(LaunchpadPreview & { id: string; key: string }) | null>(
    null
  )
  const generation = useRef(0)
  const dismiss = useCallback(() => {
    generation.current++
    setPreview(null)
  }, [])
  const exitPreview = useCallback(() => {
    if (!preview) return
    dismiss()
    void getCurrentWindow()
      .emitTo('ai', 'desktopgo:dismiss-preview', preview.key)
      .catch(error => console.error('Failed to notify AI of preview dismissal:', error))
  }, [dismiss, preview])
  useEffect(() => {
    locked.current = blocked
  }, [blocked])
  useEffect(() => {
    const main = getCurrentWindow()
    const closed = main.listen('desktopgo:ai-closed', dismiss)
    const editing = () => locked.current || document.querySelector('[data-icon-dragging="true"]')
    const unlisten = main.listen<LayoutRequest>('desktopgo:layout-request', async event => {
      const request = event.payload
      const reply = (output: unknown, error?: string) =>
        invoke('complete_layout_request', { id: request.id, output, error })
      if (request.action === 'clearPreview') {
        dismiss()
        return reply({ ok: true })
      }
      if (busy.current || editing()) return reply(null, '启动台正在编辑布局，请稍后重试。')
      busy.current = true
      const token = generation.current
      try {
        const { organize } = await import('../ai/organizeService')
        await useIconStore.getState().fetchIcons('ifChanged')
        const { error, loading } = useIconStore.getState()
        if (error || loading) throw new Error(error || '正在加载图标，请稍后重试。')
        const result = await organize(request, {
          current: () => {
            if (editing()) throw new Error('启动台正在编辑布局，请稍后重试。')
            return useIconStore.getState()
          },
          defaultScrollGroupName: index => translate('网格 {index}', { index: index + 1 }),
          showPreview: next => {
            if (token !== generation.current || editing()) throw new Error('预览已取消。')
            beforePreview()
            setPreview({ ...next, id: request.id, key: request.input.previewKey ?? request.id })
          },
          refresh: () => {
            dismiss()
            refresh()
            void useIconStore.getState().fetchIcons('ifChanged')
          },
        })
        return reply(request.action === 'showPreview' ? { id: request.id } : result)
      } catch (error) {
        if (request.action === 'showPreview') dismiss()
        return reply(null, String(error))
      } finally {
        busy.current = false
      }
    })
    return () => {
      void closed.then(dispose => dispose())
      void unlisten.then(dispose => dispose())
    }
  }, [beforePreview, dismiss, refresh])
  return { preview, dismiss: exitPreview }
}
