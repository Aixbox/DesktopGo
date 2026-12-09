import type { ComponentProps } from 'react'
import { RunningAppIndicator } from '@/components/launchpad/RunningAppIndicator'
import { useRunningAppState } from '@/components/launchpad/useRunningAppStates'
import { translate } from '@/lib/i18n'
import type { DesktopIcon } from '@/types'

export function DockAppButton({
  icon,
  name,
  size,
  folderPreview,
  children,
  ...props
}: ComponentProps<'button'> & {
  icon: DesktopIcon
  name: string
  size: number
  folderPreview: boolean
}) {
  const runningState = useRunningAppState(icon.id)
  return (
    <button
      {...props}
      type="button"
      title={name}
      aria-label={name}
      aria-description={
        runningState ? translate(runningState === 'foreground' ? '前台运行' : '运行中') : undefined
      }
    >
      <div
        className={`relative transition-opacity duration-150 ${folderPreview ? 'opacity-0' : 'opacity-100'}`}
      >
        {icon.icon_base64 ? (
          <img
            src={icon.icon_base64}
            alt={name}
            className="icon-image launchpad-icon-artwork object-contain"
            style={{ width: size, height: size }}
            draggable={false}
          />
        ) : (
          <div
            className="icon-image launchpad-icon-artwork bg-foreground/8 dark:bg-white/12"
            style={{ width: size, height: size }}
            aria-hidden="true"
          />
        )}
        {runningState && !folderPreview ? (
          <RunningAppIndicator state={runningState} style={{ top: 'calc(100% + 2px)' }} />
        ) : null}
      </div>
      {children}
    </button>
  )
}
