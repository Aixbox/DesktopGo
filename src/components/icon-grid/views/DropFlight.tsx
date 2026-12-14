import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useReducedMotion } from 'framer-motion'
import { buildDropLandingKeyframes } from '../domain/dropLandingMotion'
import type { FolderDropFlight } from '../state/types'

export function DropFlight({
  flight,
  duration,
  children,
}: {
  flight: FolderDropFlight
  duration: number
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  const { startX, startY, endX, endY, startSize, endSize } = flight
  const deltaX = startX - endX
  const deltaY = startY - endY
  const endScale = endSize / Math.max(1, startSize)

  useLayoutEffect(() => {
    const node = ref.current
    if (!node || reducedMotion) return
    const animation = node.animate(buildDropLandingKeyframes({ deltaX, deltaY, endScale }), {
      duration,
    })
    return () => animation.cancel()
  }, [deltaX, deltaY, duration, endScale, reducedMotion])

  return (
    <div
      ref={ref}
      className="launchpad-drop-flight pointer-events-none fixed"
      style={{
        left: endX - startSize / 2,
        top: endY - startSize / 2,
        width: startSize,
        height: startSize,
        zIndex: 55,
        transform: `scale(${endScale})`,
      }}
    >
      {children}
    </div>
  )
}
