import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useIconStore } from '@/stores/iconStore'
import { translate } from '@/lib/i18n'
import type { LaunchpadPreview, LayoutRequest } from '../ai/organizeService'
import type { PersistedLayout } from '../icon-grid/model'

type ActivePreview = LaunchpadPreview & { id: string; key: string; snapshotId?: string }

export function useLayoutRequests(
  blocked: boolean,
  refresh: () => void,
  beforePreview: () => void
) {
  const busy = useRef(false)
  const locked = useRef(blocked)
  const [preview, setPreview] = useState<ActivePreview | null>(null)
  // Keep edits out of the hydration props: feeding each drop back into the grid resets it.
  const current = useRef<ActivePreview | null>(null)
  const closedKey = useRef<string | null>(null)
  const notifyTimer = useRef<number | undefined>(undefined)
  const editPreview = useCallback(
    (layout: PersistedLayout) => {
      const active = current.current
      if (!preview || !active || active.id !== preview.id) return
      const revision = (active.previewRevision ?? 0) + 1
      current.current = { ...active, layout, previewRevision: revision }
      window.clearTimeout(notifyTimer.current)
      notifyTimer.current = window.setTimeout(() => {
        if (
          current.current?.id !== active.id ||
          document.querySelector('[data-icon-dragging="true"]')
        )
          return
        void getCurrentWindow()
          .emitTo('ai', 'desktopgo:preview-edited', { id: active.id, revision, layout })
          .catch(error => console.error('Failed to sync layout draft:', error))
      }, 100)
    },
    [preview]
  )
  const generation = useRef(0)
  const dismiss = useCallback(() => {
    generation.current++
    if (current.current) closedKey.current = current.current.key
    current.current = null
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
      if (request.action === 'previewStatus')
        return reply({
          id: current.current?.id ?? null,
          revision: current.current?.previewRevision,
          layout: current.current?.layout,
        })
      if (
        request.action === 'snapshot' &&
        request.input.snapshotId &&
        request.input.snapshotId === current.current?.snapshotId
      ) {
        request.input.previewId = current.current.id
      }
      if (request.action === 'clearPreview') {
        if (!request.input.previewKey || request.input.previewKey === current.current?.key)
          dismiss()
        return reply({ ok: true })
      }
      if (request.action === 'showPreview' && request.input.previewKey === closedKey.current) {
        return reply(null, '预览已取消。')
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
            const source = request.input.sourcePreview
            if (
              source &&
              source.id === current.current?.id &&
              source.revision !== (current.current.previewRevision ?? 0)
            ) {
              throw new Error('预览已手动调整，请基于最新布局重试。')
            }
            beforePreview()
            current.current = {
              ...next,
              id: request.id,
              key: request.input.previewKey ?? request.id,
              snapshotId: request.input.snapshotId,
            }
            setPreview(current.current)
          },
          currentPreview: id => {
            if (current.current?.id !== id || editing()) throw new Error('预览已取消。')
            return current.current
          },
          refresh: () => {
            dismiss()
            refresh()
            void useIconStore.getState().fetchIcons('ifChanged')
          },
        })
        return reply(request.action === 'showPreview' ? { id: request.id } : result)
      } catch (error) {
        return reply(null, String(error))
      } finally {
        busy.current = false
      }
    })
    return () => {
      window.clearTimeout(notifyTimer.current)
      void closed.then(dispose => dispose())
      void unlisten.then(dispose => dispose())
    }
  }, [beforePreview, dismiss, refresh])
  return { preview, editPreview, dismiss: exitPreview }
}
