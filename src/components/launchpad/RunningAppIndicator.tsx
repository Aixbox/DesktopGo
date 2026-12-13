import { motion, type MotionStyle, type Transition } from 'framer-motion'
import type { RunningAppState } from './runningAppStatusService'

export function RunningAppIndicator({
  state,
  style,
  compact = false,
  layoutId,
  transition,
}: {
  state: RunningAppState
  style: MotionStyle
  compact?: boolean
  layoutId?: string
  transition?: Transition
}) {
  return (
    <motion.span
      aria-hidden="true"
      data-app-indicator={state}
      data-compact={compact || undefined}
      layoutId={layoutId}
      layoutCrossfade={layoutId ? true : undefined}
      transition={transition}
      data-folder-open-artwork={compact ? undefined : layoutId}
      data-folder-return-artwork={compact ? layoutId : undefined}
      className="app-running-indicator pointer-events-none absolute inset-x-0 z-10 mx-auto rounded-full"
      style={style}
    />
  )
}
