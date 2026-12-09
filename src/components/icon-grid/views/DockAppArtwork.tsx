import type { RunningAppState } from '@/components/launchpad/runningAppStatusService'
import { RunningAppIndicator } from '@/components/launchpad/RunningAppIndicator'
import type { DesktopIcon } from '@/types'

export function DockAppArtwork({
  icon,
  name,
  size,
  folderPreview,
  runningState,
}: {
  icon: DesktopIcon
  name: string
  size: number
  folderPreview: boolean
  runningState: RunningAppState | undefined
}) {
  return (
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
        <RunningAppIndicator state={runningState} style={{ top: '100%' }} />
      ) : null}
    </div>
  )
}
