import { motion, type MotionStyle } from 'framer-motion'

export function RunningAppIndicator({ style }: { style: MotionStyle }) {
  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute left-1/2 z-10 h-0.5 w-3 -translate-x-1/2 rounded-full bg-foreground/80 shadow-[0_0_2px_var(--background)]"
      style={style}
    />
  )
}
