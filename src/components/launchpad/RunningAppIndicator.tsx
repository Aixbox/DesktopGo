import { motion, type MotionStyle } from 'framer-motion'
import type { RunningAppState } from './runningAppStatusService'

export function RunningAppIndicator({
  state,
  style,
  compact = false,
}: {
  state: RunningAppState
  style: MotionStyle
  compact?: boolean
}) {
  return (
    <motion.span
      aria-hidden="true"
      data-app-indicator={state}
      data-compact={compact || undefined}
      className="app-running-indicator pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-full"
      style={style}
    />
  )
}
