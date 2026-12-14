import { motion, type Transition } from 'framer-motion'
import { Check } from 'lucide-react'
import { getFolderChildSelectionLayoutId } from './folderVisualPolicy'
import { ICON_SELECTION_BADGE_BOUNDS } from './iconTileMetrics'

export function IconSelectionBadge({
  selected,
  artworkLayoutId,
  transition,
  className,
}: {
  selected: boolean
  artworkLayoutId?: string
  transition?: Transition
  className: string
}) {
  const badge = {
    'data-icon-selection-badge': true,
    'aria-hidden': true,
    className: `pointer-events-none absolute flex items-center justify-center rounded-full border text-xs ${className} ${
      selected
        ? 'border-primary bg-primary text-primary-foreground'
        : 'border-border/70 bg-background/72 text-transparent shadow-sm dark:border-white/60 dark:bg-black/30'
    }`,
    style: ICON_SELECTION_BADGE_BOUNDS,
    children: selected ? <Check className="h-3 w-3" strokeWidth={3} /> : null,
  }
  if (!artworkLayoutId) return <span {...badge} />
  return (
    <motion.span
      {...badge}
      layoutId={getFolderChildSelectionLayoutId(artworkLayoutId)}
      layoutCrossfade
      transition={transition}
    />
  )
}
