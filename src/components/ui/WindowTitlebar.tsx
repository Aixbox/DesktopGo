import type { ReactNode } from 'react'
import { Copy, Minus, Square, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { WindowFrame } from './useWindowFrame'

function WindowControlButton({
  label,
  onClick,
  tone = 'default',
  children,
}: {
  label: string
  onClick: () => void
  tone?: 'default' | 'danger'
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-8 w-8 items-center justify-center rounded-button border border-transparent text-sm transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
        tone === 'danger'
          ? 'text-muted-foreground hover:bg-red-500/12 hover:text-red-500 dark:hover:text-red-300'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground'
      }`}
    >
      <span className="flex h-4 w-4 items-center justify-center">{children}</span>
    </button>
  )
}

export function WindowTitlebar({
  frame,
  onClose = frame.close,
  children,
}: {
  frame: WindowFrame
  onClose?: () => void
  children: ReactNode
}) {
  return (
    <header
      {...frame.dragRegion}
      className="settings-titlebar-surface relative flex h-12 shrink-0 cursor-grab items-center gap-3 px-4 active:cursor-grabbing"
    >
      {children}
      <div data-no-window-drag="true" className="flex shrink-0 cursor-default items-center gap-1">
        <WindowControlButton label={translate('最小化')} onClick={frame.minimize}>
          <Minus className="h-4 w-4" />
        </WindowControlButton>
        <WindowControlButton
          label={frame.isMaximized ? translate('还原窗口') : translate('最大化')}
          onClick={frame.toggleMaximize}
        >
          {frame.isMaximized ? (
            <Copy className="h-3.5 w-3.5" />
          ) : (
            <Square className="h-3.5 w-3.5" />
          )}
        </WindowControlButton>
        <WindowControlButton label={translate('关闭')} tone="danger" onClick={onClose}>
          <X className="h-4 w-4" />
        </WindowControlButton>
      </div>
    </header>
  )
}
