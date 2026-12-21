import { invoke } from '@tauri-apps/api/core'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import { removeIconFromCurrentLayouts } from '../icon-grid/services/layoutStore'
import type { DragOutResult } from './iconDragOutGesture'

let dragOutInProgress = false

export function useIconDragOut() {
  const toast = useToast()

  return (
    iconId: string,
    handoff: () => void,
    anchor?: { x: number; y: number },
    onEnd?: (result: DragOutResult) => void
  ) => {
    if (dragOutInProgress) return false
    dragOutInProgress = true
    let outcome: DragOutResult = 'cancelled'
    void (async () => {
      // Clear the internal session and release its capture on this pointermove,
      // before awaiting IPC or letting pointerup commit the layout.
      handoff()
      outcome = await invoke<DragOutResult>('drag_out_icon', { id: iconId, anchor })
      if (outcome === 'moved') {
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
        onEnd?.(outcome)
      })
    return true
  }
}
