import type { DragState, GridDropLanding } from '../state/types'

export const DROP_LANDING_DURATION_MS = 420

export function getGridDropLanding(
  session: DragState,
  reducedMotion: boolean | null
): GridDropLanding | null {
  if (session.context !== 'outer' || reducedMotion) return null
  const { draggingIds, pointerX, pointerY } = session
  return { draggingIds, pointerX, pointerY }
}

interface DropLandingMotion {
  deltaX: number
  deltaY: number
  startScale?: number
  endScale?: number
}

export interface DropMotionPose {
  offset: number
  easing?: string
  left: number
  top: number
  scaleX: number
  scaleY: number
  rotation?: number
}

export function toDropTransformFrame(pose: DropMotionPose) {
  const { offset, easing, left, top, scaleX, scaleY, rotation } = pose
  const turn = rotation === undefined ? '' : ` rotate(${rotation}deg)`
  return {
    offset,
    easing,
    transform: `translate3d(${left}px, ${top}px, 0) scale(${scaleX}, ${scaleY})${turn}`,
  }
}

export function buildDropLandingPoses({
  deltaX,
  deltaY,
  startScale = 1,
  endScale = 1,
}: DropLandingMotion): DropMotionPose[] {
  const distance = Math.max(1, Math.hypot(deltaX, deltaY))
  const overshoot = Math.min(distance * 0.1, 7 * endScale)
  const contactX = (-deltaX / distance) * overshoot
  const contactY = (-deltaY / distance) * overshoot
  const settle = 'cubic-bezier(0.37, 0, 0.33, 1)'
  return [
    {
      offset: 0,
      left: deltaX,
      top: deltaY,
      scaleX: startScale,
      scaleY: startScale,
      easing: 'cubic-bezier(0.2, 0.65, 0.35, 1)',
    },
    {
      offset: 0.34,
      left: contactX,
      top: contactY + 2 * endScale,
      scaleX: 1.075 * endScale,
      scaleY: 0.87 * endScale,
      easing: settle,
    },
    {
      offset: 0.58,
      left: -contactX * 0.35,
      top: -contactY * 0.35 - 4 * endScale,
      scaleX: 0.96 * endScale,
      scaleY: 1.08 * endScale,
      easing: settle,
    },
    {
      offset: 0.79,
      left: contactX * 0.1,
      top: endScale,
      scaleX: 1.018 * endScale,
      scaleY: 0.97 * endScale,
      easing: settle,
    },
    { offset: 1, left: 0, top: 0, scaleX: endScale, scaleY: endScale },
  ]
}

export function buildDropLandingKeyframes(motion: DropLandingMotion) {
  return buildDropLandingPoses(motion).map(toDropTransformFrame)
}
