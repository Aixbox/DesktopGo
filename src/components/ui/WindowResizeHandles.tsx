import { createPortal } from 'react-dom'
import { getCurrentWindow } from '@tauri-apps/api/window'

const handles = [
  ['North', 'inset-x-0 top-0 h-[var(--resize-edge)] cursor-ns-resize'],
  ['South', 'inset-x-0 bottom-0 h-[var(--resize-edge)] cursor-ns-resize'],
  ['West', 'inset-y-0 left-0 w-[var(--resize-edge)] cursor-ew-resize'],
  ['East', 'inset-y-0 right-0 w-[var(--resize-edge)] cursor-ew-resize'],
  ['NorthWest', 'top-0 left-0 size-[var(--resize-corner)] cursor-nwse-resize'],
  ['NorthEast', 'top-0 right-0 size-[var(--resize-corner)] cursor-nesw-resize'],
  ['SouthWest', 'bottom-0 left-0 size-[var(--resize-corner)] cursor-nesw-resize'],
  ['SouthEast', 'bottom-0 right-0 size-[var(--resize-corner)] cursor-nwse-resize'],
] as const

export function WindowResizeHandles() {
  return createPortal(
    <div
      aria-hidden="true"
      className="window-resize-handles pointer-events-none fixed inset-0 z-50"
    >
      {handles.map(([direction, position]) => (
        <div
          key={direction}
          className={`pointer-events-auto absolute touch-none ${position}`}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            event.preventDefault()
            void getCurrentWindow()
              .startResizeDragging(direction)
              .catch(error => console.error('Failed to resize window:', error))
          }}
        />
      ))}
    </div>,
    document.body
  )
}
