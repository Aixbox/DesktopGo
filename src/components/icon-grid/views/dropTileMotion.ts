import { toDropTransformFrame, type DropMotionPose } from '../domain/dropLandingMotion'

const MAX_EDGE_TRAVEL = 4

function limitStretch(scale: number, size: number) {
  const limit = (2 * MAX_EDGE_TRAVEL) / Math.max(1, size)
  return Math.min(1 + limit, Math.max(1 - limit, scale))
}

export function animateDropTile(
  tile: HTMLElement,
  poses: DropMotionPose[],
  options: { duration: number; easing?: string; id?: string },
  layer?: { zIndex: number; transformOrigin: string }
) {
  const surface = tile.querySelector<HTMLElement>('[data-folder-tile-material], .icon-image')
  if (!surface) {
    return tile.animate(
      poses.map(pose => ({ ...toDropTransformFrame(pose), ...layer })),
      options
    )
  }

  const { offsetWidth, offsetHeight } = surface
  const position = poses.map(({ offset, easing, left, top }) => ({
    offset,
    easing,
    transform: `translate(${left}px, ${top}px)`,
    ...(layer && { zIndex: layer.zIndex }),
  }))
  const shape = poses.map(({ offset, easing, scaleX, scaleY, rotation }) => {
    const width = offset === 0 ? scaleX : limitStretch(scaleX, offsetWidth)
    const height = offset === 0 ? scaleY : limitStretch(scaleY, offsetHeight)
    return {
      offset,
      easing,
      scale: `${width} ${height}`,
      ...(rotation !== undefined && { rotate: `${rotation}deg` }),
    }
  })
  const movement = tile.animate(position, options)
  const stretch = surface.animate(shape, options)
  movement.addEventListener('cancel', () => stretch.cancel(), { once: true })
  return movement
}
