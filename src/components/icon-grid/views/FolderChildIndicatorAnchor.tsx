import { motion } from 'framer-motion'
import { useRunningAppState } from '@/components/launchpad/useRunningAppStates'
import {
  FOLDER_SHARED_LAYOUT_TRANSITION,
  getFolderChildIndicatorLayoutId,
} from './folderVisualPolicy'

/** Compact, stacked and Dock previews don't show a bar at rest. Give a running
 * child's bar a small, transparent endpoint directly below its own artwork. */
export function FolderChildIndicatorAnchor({
  appId,
  artworkLayoutId,
  reducedMotion,
}: {
  appId: string
  artworkLayoutId: string
  reducedMotion: boolean
}) {
  const state = useRunningAppState(appId)
  if (!state) return null
  const layoutId = getFolderChildIndicatorLayoutId(artworkLayoutId)
  return (
    <motion.span
      aria-hidden="true"
      data-folder-hidden-artwork-anchor
      data-folder-return-artwork={layoutId}
      layoutId={layoutId}
      layoutCrossfade
      transition={reducedMotion ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION}
      className="pointer-events-none absolute"
      style={{ left: 'calc(50% - 1px)', top: '100%', width: 2, height: 1, opacity: 0 }}
    />
  )
}
