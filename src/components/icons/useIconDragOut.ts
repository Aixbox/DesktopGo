import { invoke } from '@tauri-apps/api/core'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import { removeIconFromCurrentLayouts } from '../icon-grid/services/layoutStore'
import type { DragOutResult } from './iconDragOutGesture'

let dragOutInProgress = false

export function useIconDragOut() {
  const toast = useToast()

  return (iconId: string, handoff: () => void, anchor?: { x: number; y: number }) => {
    if (dragOutInProgress) return false
    dragOutInProgress = true
    void (async () => {
      // Clear the internal session and release its capture on this pointermove,
      // before awaiting IPC or letting pointerup commit the layout.
      handoff()
      const result = await invoke<DragOutResult>('drag_out_icon', { id: iconId, anchor })
      if (result === 'retained') {
        toast.info(translate('Windows 未确认文件移出，已保留图标。'))
      } else if (result === 'moved') {
        try {
          await removeIconFromCurrentLayouts(iconId)
          toast.success(translate('已移出文件并移除图标。'))
        } catch (error) {
          toast.error(translate('文件已移出，但保存布局失败：{error}', { error: String(error) }))
        } finally {
          await useIconStore.getState().fetchIcons()
        }
      }
    })()
      .catch(error => toast.error(translate('拖出文件失败：{error}', { error: String(error) })))
      .finally(() => {
        dragOutInProgress = false
      })
    return true
  }
}
