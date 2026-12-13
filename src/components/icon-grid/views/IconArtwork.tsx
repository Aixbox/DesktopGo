import { AppWindow } from 'lucide-react'
import { motion, type MotionValue, type Transition } from 'framer-motion'
import type { DesktopIcon } from '../../../types'
import { getIconBackgroundStyle } from '../../../lib/iconBackground'
import { iconPreviewSize } from '../../../lib/iconPreview'
import { useIconDominantColor } from '../hooks/useIconDominantColor'
import { useRoundedIcon } from '../hooks/useRoundedIcon'

/** One artwork layer for workspace tiles and drag/landing previews. */
export function IconArtwork({
  icon,
  enlarged,
  fallbackSize,
  imageSize,
  displaySize,
  name = icon.name,
  artworkLayoutId,
  artworkTransition,
  artworkCrossfade = false,
  onArtworkError,
}: {
  icon: DesktopIcon
  enlarged: boolean
  fallbackSize: number
  imageSize?: number
  displaySize?: MotionValue<number>
  name?: string
  artworkLayoutId?: string
  artworkTransition?: Transition
  artworkCrossfade?: boolean
  onArtworkError?: () => void
}) {
  const source =
    enlarged && icon.icon_base64 ? iconPreviewSize(icon.icon_base64, 256) : icon.icon_base64
  const color = useIconDominantColor(enlarged ? source : undefined)
  const roundedImage = useRoundedIcon(enlarged ? source : undefined)
  const foregroundStyle = {
    ...(imageSize === undefined
      ? {}
      : {
          width: displaySize ?? imageSize,
          height: displaySize ?? imageSize,
          flexShrink: 0,
          transition: displaySize ? 'none' : enlarged ? 'inherit' : undefined,
        }),
    // Rounded pixels already follow the visible artwork, including its transparent padding.
    ...(enlarged
      ? {
          borderRadius: roundedImage ? 0 : '25%',
          clipPath: roundedImage ? 'none' : 'inset(0 round 25%)',
        }
      : {}),
  }
  return (
    <>
      {color ? (
        <span
          aria-hidden="true"
          data-icon-color-fill
          className="pointer-events-none absolute inset-0"
          style={{
            ...getIconBackgroundStyle(color),
            opacity: 'var(--launchpad-icon-opacity, 1)',
          }}
        />
      ) : null}
      {icon.icon_base64 ? (
        <motion.img
          data-folder-open-artwork={artworkLayoutId}
          layoutId={artworkLayoutId}
          layoutCrossfade={artworkLayoutId ? artworkCrossfade : undefined}
          transition={artworkTransition}
          src={roundedImage ?? source}
          alt={name}
          draggable={false}
          onError={onArtworkError}
          className="launchpad-icon-artwork relative h-full w-full object-contain"
          style={enlarged || imageSize !== undefined ? foregroundStyle : undefined}
        />
      ) : (
        <motion.span
          data-folder-open-artwork={artworkLayoutId}
          layoutId={artworkLayoutId}
          layoutCrossfade={artworkLayoutId ? artworkCrossfade : undefined}
          transition={artworkTransition}
          className="launchpad-icon-artwork relative shrink-0 text-foreground/60"
          aria-hidden="true"
          style={{ width: displaySize ?? fallbackSize, height: displaySize ?? fallbackSize }}
        >
          <AppWindow className="h-full w-full" />
        </motion.span>
      )}
    </>
  )
}
