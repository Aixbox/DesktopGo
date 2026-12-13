import { useRef, type PointerEvent } from 'react'
import { MoveUpRight } from 'lucide-react'
import { MenuItem } from '@/components/ui/menu'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import { useDismissItemMenu } from './focusedItemMenuContext'
import { hasDragOutTravel } from './iconDragOutGesture'
import { useIconDragOut } from './useIconDragOut'

export function IconDragOutMenuItem({
  iconId,
  kind,
}: {
  iconId: string
  kind: 'file' | 'shortcut'
}) {
  const toast = useToast()
  const dismiss = useDismissItemMenu()
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  const startDragOut = useIconDragOut()
  const label = translate(kind === 'shortcut' ? '按住并拖出快捷方式' : '按住并拖出文件')

  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    start.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pointer = start.current
    if (!pointer || pointer.id !== event.pointerId) return
    if (!hasDragOutTravel(pointer, event)) return
    startDragOut(iconId, () => {
      start.current = null
      if (event.currentTarget.hasPointerCapture(pointer.id)) {
        event.currentTarget.releasePointerCapture(pointer.id)
      }
      dismiss()
    })
  }

  const clearPointer = () => {
    start.current = null
  }

  return (
    <MenuItem
      className="cursor-grab gap-2 px-2.5 py-2 active:cursor-grabbing"
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={clearPointer}
      onPointerCancel={clearPointer}
      onLostPointerCapture={clearPointer}
      onSelect={event => {
        event.preventDefault()
        toast.info(translate('按住此项，拖到桌面、资源管理器或支持接收文件的应用。'))
      }}
    >
      <MoveUpRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      <span>{label}</span>
    </MenuItem>
  )
}
