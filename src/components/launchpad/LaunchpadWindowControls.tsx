import type { ReactNode } from 'react'
import { AlignCenter, Archive, Bot, Minus, Pin, Wallpaper, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { LaunchpadUpdateButton } from './LaunchpadUpdateButton'
import { useAiWindowOpen } from './useAiWindowOpen'

function reserveControlsWidth(controls: HTMLDivElement | null) {
  const surface = controls?.closest<HTMLElement>('.launchpad-bg')
  if (!controls || !surface) return
  const update = () =>
    surface.style.setProperty('--launchpad-controls-width', `${controls.offsetWidth}px`)
  update()
  const observer = new ResizeObserver(update)
  observer.observe(controls)
  return () => {
    observer.disconnect()
    surface.style.removeProperty('--launchpad-controls-width')
  }
}

interface WindowControlButtonProps {
  label: string
  onClick: () => void
  tone?: 'default' | 'danger'
  active?: boolean
  disabled?: boolean
  children: ReactNode
}

function WindowControlButton({
  label,
  onClick,
  tone = 'default',
  active,
  disabled = false,
  children,
}: WindowControlButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      data-no-window-drag="true"
      onPointerDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation()
        onClick()
      }}
      className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-sm border border-transparent text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-50 ${
        active
          ? 'accent-tonal'
          : tone === 'danger'
            ? 'text-muted-foreground hover:bg-red-500/12 hover:text-red-500 dark:hover:text-red-300'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
      }`}
    >
      <span className="flex h-4 w-4 items-center justify-center">{children}</span>
    </button>
  )
}

interface LaunchpadWindowControlsProps {
  windowPersistentEnabled: boolean
  alwaysOnTopEnabled: boolean
  desktopTileEnabled: boolean
  desktopTileBusy: boolean
  onOpenDrawer?: () => void
  onToggleAi: () => void
  onToggleAlwaysOnTop: () => void
  onToggleDesktopTile: () => void
  onCenterDesktopTile: () => void
  onMinimize: () => void
  onClose: () => void
}

export function LaunchpadWindowControls({
  windowPersistentEnabled,
  alwaysOnTopEnabled,
  desktopTileEnabled,
  desktopTileBusy,
  onOpenDrawer,
  onToggleAi,
  onToggleAlwaysOnTop,
  onToggleDesktopTile,
  onCenterDesktopTile,
  onMinimize,
  onClose,
}: LaunchpadWindowControlsProps) {
  const aiOpen = useAiWindowOpen()
  return (
    <div
      ref={reserveControlsWidth}
      data-no-window-drag="true"
      className="absolute right-5 top-5 z-40 flex items-center gap-2"
    >
      <LaunchpadUpdateButton />
      <div className="launchpad-glass-panel-strong flex items-center rounded-xl border border-border/80 px-1.5 py-1">
        {onOpenDrawer && (
          <WindowControlButton label={translate('打开抽屉')} onClick={onOpenDrawer}>
            <Archive className="size-4" aria-hidden="true" />
          </WindowControlButton>
        )}
        <WindowControlButton
          label={desktopTileEnabled ? translate('退出桌面磁贴模式') : translate('开启桌面磁贴模式')}
          active={desktopTileEnabled}
          disabled={desktopTileBusy}
          onClick={onToggleDesktopTile}
        >
          <Wallpaper className="h-4 w-4" />
        </WindowControlButton>
        {desktopTileEnabled ? (
          <WindowControlButton label={translate('定位到桌面中心')} onClick={onCenterDesktopTile}>
            <AlignCenter className="h-4 w-4" />
          </WindowControlButton>
        ) : null}
      </div>
      <div className="launchpad-glass-panel-strong flex items-center rounded-xl border border-border/80 px-1.5 py-1">
        <WindowControlButton
          label={translate(aiOpen ? 'AI 整理已打开，点击切换到对话' : '打开 AI 整理')}
          active={aiOpen}
          onClick={onToggleAi}
        >
          <span className="relative">
            <Bot className="size-4" aria-hidden="true" />
            {aiOpen && (
              <span
                aria-hidden="true"
                className="absolute -right-1 -top-1 size-1.5 rounded-full bg-current"
              />
            )}
          </span>
        </WindowControlButton>
      </div>
      {windowPersistentEnabled && !desktopTileEnabled ? (
        <>
          <div className="launchpad-glass-panel-strong flex items-center rounded-xl border border-border/80 px-1.5 py-1">
            <WindowControlButton
              label={alwaysOnTopEnabled ? translate('取消置顶') : translate('置顶窗口')}
              onClick={onToggleAlwaysOnTop}
            >
              <Pin className={`h-4 w-4 ${alwaysOnTopEnabled ? 'accent-foreground' : ''}`} />
            </WindowControlButton>
          </div>
          <div className="launchpad-glass-panel-strong flex items-center gap-1 rounded-xl border border-border/80 px-1.5 py-1">
            <WindowControlButton label={translate('最小化')} onClick={onMinimize}>
              <Minus className="h-4 w-4" />
            </WindowControlButton>
            <WindowControlButton label={translate('关闭窗口')} tone="danger" onClick={onClose}>
              <X className="h-4 w-4" />
            </WindowControlButton>
          </div>
        </>
      ) : null}
    </div>
  )
}
