import type { DragState, DropImpactEvent, GridDropLanding } from '../state/types'
import {
  buildDropLandingPoses,
  DROP_LANDING_DURATION_MS,
  type DropMotionPose,
} from '../domain/dropLandingMotion'
import { resolveDropLandingPose } from '../hooks/dropFlightGeometry'
import { GRID_REFLOW_ANIMATION_ID } from '../hooks/reorderMotion'
import { getStackedIconScale } from './stackedIconMotion'
import { animateDropTile } from './dropTileMotion'

export const DROP_IMPACT_DURATION_MS = 460
export const DROP_IMPACT_EASING = 'cubic-bezier(0.22, 1.12, 0.36, 1.02)'

const DROP_IMPACT_RADIUS_FACTOR = 1.75
const DROP_IMPACT_OFFSET_PX = 4
const DROP_IMPACT_MAX_STRETCH = 0.055
const DROP_IMPACT_MAX_ROTATION = 2.8

export interface DropImpactPosition {
  left: number
  top: number
}

export interface DropImpactKeyframeOptions {
  deltaX: number
  deltaY: number
  radialOffsetX?: number
  radialOffsetY?: number
  strength: number
}

export interface AnimateDropImpactNodesOptions {
  nodes: Map<string, HTMLDivElement>
  animations: Map<string, Animation>
  previousPositions: Map<string, DropImpactPosition> | null
  impact: DropImpactEvent
  landingIds?: readonly string[]
  itemWidth: number
  itemHeight: number
  gridGap: number
  reducedMotion: boolean
}

export function resolveOuterDropImpactTarget(
  session: Pick<
    DragState,
    'context' | 'draggingId' | 'previewSlotIndex' | 'folderPreviewTargetId' | 'hoverTargetId'
  >
): Pick<DropImpactEvent, 'itemId' | 'targetId'> | null {
  if (session.context !== 'outer') return null
  const hasDropLocation =
    session.previewSlotIndex !== null ||
    session.folderPreviewTargetId !== null ||
    session.hoverTargetId !== null
  if (!hasDropLocation) return null

  return {
    itemId: session.draggingId,
    targetId: session.folderPreviewTargetId ?? session.draggingId,
  }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/** Smoothly fades a shockwave as it travels away from the landing tile. */
export function resolveDropImpactStrength(distance: number, radius: number): number {
  if (radius <= 0 || distance >= radius) return 0
  const progress = clamp(1 - distance / radius, 0, 1)
  return progress * progress * (3 - 2 * progress)
}

/**
 * Builds a short spring response for a grid tile. The first channel settles the
 * layout delta while the scale channels carry the squash-and-stretch response.
 */
export function buildDropImpactPoses({
  deltaX,
  deltaY,
  radialOffsetX = 0,
  radialOffsetY = 0,
  strength,
}: DropImpactKeyframeOptions): DropMotionPose[] {
  const intensity = clamp(strength, 0, 1)
  const stretch = (0.018 + DROP_IMPACT_MAX_STRETCH * intensity) * 0.5
  const travelX = Math.abs(deltaX) + Math.abs(radialOffsetX)
  const travelY = Math.abs(deltaY) + Math.abs(radialOffsetY)
  const horizontal = travelX >= travelY
  const rotation = clamp(
    ((deltaX + radialOffsetX) * 0.012 - (deltaY + radialOffsetY) * 0.008) * intensity,
    -DROP_IMPACT_MAX_ROTATION,
    DROP_IMPACT_MAX_ROTATION
  )
  const firstTranslateX = deltaX * 0.72 + radialOffsetX
  const firstTranslateY = deltaY * 0.72 + radialOffsetY
  const secondTranslateX = deltaX * 0.2 + radialOffsetX * 0.35
  const secondTranslateY = deltaY * 0.2 + radialOffsetY * 0.35

  const squashX = horizontal ? 1 - stretch : 1 + stretch
  const squashY = horizontal ? 1 + stretch : 1 - stretch
  const reboundX = horizontal ? 1 + stretch * 0.55 : 1 - stretch * 0.55
  const reboundY = horizontal ? 1 - stretch * 0.55 : 1 + stretch * 0.55

  return [
    { offset: 0, left: deltaX, top: deltaY, scaleX: 1, scaleY: 1, rotation: 0 },
    {
      offset: 0.24,
      left: firstTranslateX,
      top: firstTranslateY,
      scaleX: squashX,
      scaleY: squashY,
      rotation,
    },
    {
      offset: 0.5,
      left: secondTranslateX,
      top: secondTranslateY,
      scaleX: reboundX,
      scaleY: reboundY,
      rotation: -rotation * 0.42,
    },
    {
      offset: 0.74,
      left: deltaX * 0.035,
      top: deltaY * 0.035,
      scaleX: 1 - stretch * 0.12,
      scaleY: 1 + stretch * 0.12,
      rotation: rotation * 0.08,
    },
    { offset: 1, left: 0, top: 0, scaleX: 1, scaleY: 1, rotation: 0 },
  ]
}

function getCenter(rect: DOMRect): DropImpactPosition {
  return { left: rect.left + rect.width / 2, top: rect.top + rect.height / 2 }
}

function getLayoutDelta(
  previous: DropImpactPosition | undefined,
  next: DOMRect
): { x: number; y: number } {
  if (!previous) return { x: 0, y: 0 }
  return { x: previous.left - next.left, y: previous.top - next.top }
}

function cancelExistingAnimation(animations: Map<string, Animation>, id: string) {
  const existing = animations.get(id)
  if (!existing) return
  existing.cancel()
  animations.delete(id)
}

export function animateGridDropLanding(
  nodes: Map<string, HTMLDivElement>,
  landing: GridDropLanding | null
) {
  if (!landing || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const tiles = landing.draggingIds.flatMap((id, index) => {
    const tile = nodes.get(id)
    if (!tile) return []
    for (const animation of tile.getAnimations()) {
      if (animation.id === GRID_REFLOW_ANIMATION_ID) animation.cancel()
    }
    return [{ tile, index }]
  })
  const poses = tiles.flatMap(({ tile, index }) => {
    const pose = resolveDropLandingPose(tile, landing)
    return pose ? [{ tile, index, ...pose }] : []
  })
  const animations = new Set<Animation>()
  for (const { tile, index, deltaX, deltaY, scale, transformOrigin } of poses) {
    const startScale = (index === 0 ? 1 : getStackedIconScale(index - 1)) / scale
    const frames = buildDropLandingPoses({ deltaX, deltaY, startScale })
    const zIndex = landing.draggingIds.length + 20 - index
    const animation = animateDropTile(
      tile,
      frames,
      { duration: DROP_LANDING_DURATION_MS },
      { transformOrigin, zIndex }
    )
    animations.add(animation)
    const clear = () => animations.delete(animation)
    animation.onfinish = clear
    animation.oncancel = clear
  }
  return () => animations.forEach(animation => animation.cancel())
}

/** Applies the landing shockwave to the dropped tile and its nearest neighbours. */
export function animateDropImpactNodes({
  nodes,
  animations,
  previousPositions,
  impact,
  landingIds,
  itemWidth,
  itemHeight,
  gridGap,
  reducedMotion,
}: AnimateDropImpactNodesOptions) {
  if (reducedMotion) return

  const targetNode = nodes.get(impact.targetId) ?? nodes.get(impact.itemId)
  const targetCenter = targetNode ? getCenter(targetNode.getBoundingClientRect()) : null
  const radius = Math.max(itemWidth, itemHeight) * DROP_IMPACT_RADIUS_FACTOR + gridGap
  const landingSet = new Set(landingIds)

  nodes.forEach((node, id) => {
    if (landingSet.has(id) || node.classList.contains('opacity-0')) return
    const nextRect = node.getBoundingClientRect()
    const delta = getLayoutDelta(previousPositions?.get(id), nextRect)
    const center = getCenter(nextRect)
    const distance = targetCenter
      ? Math.hypot(center.left - targetCenter.left, center.top - targetCenter.top)
      : Number.POSITIVE_INFINITY
    const weight = targetCenter ? resolveDropImpactStrength(distance, radius) : 0
    const hasLayoutDelta = Math.abs(delta.x) > 0.5 || Math.abs(delta.y) > 0.5
    if (!hasLayoutDelta && weight <= 0 && id !== impact.targetId) return

    const strength = id === impact.targetId ? 1 : Math.max(0.22, weight)
    const radialDistance = Math.min(DROP_IMPACT_OFFSET_PX, distance * 0.06) * weight
    const radialX = targetCenter ? (center.left - targetCenter.left) / Math.max(1, distance) : 0
    const radialY = targetCenter ? (center.top - targetCenter.top) / Math.max(1, distance) : 0

    cancelExistingAnimation(animations, id)
    node.style.transition = 'none'
    const landing = id === impact.itemId && id === impact.targetId
    const frames = landing
      ? buildDropLandingPoses({ deltaX: delta.x, deltaY: delta.y })
      : buildDropImpactPoses({
          deltaX: delta.x,
          deltaY: delta.y,
          radialOffsetX: radialX * radialDistance,
          radialOffsetY: radialY * radialDistance,
          strength,
        })
    const animation = animateDropTile(node, frames, {
      id: GRID_REFLOW_ANIMATION_ID,
      duration: landing ? DROP_LANDING_DURATION_MS : DROP_IMPACT_DURATION_MS,
      easing: landing ? 'linear' : DROP_IMPACT_EASING,
    })
    const clearAnimation = () => {
      if (animations.get(id) !== animation) return
      animations.delete(id)
      node.style.transition = ''
    }
    animation.onfinish = clearAnimation
    animation.oncancel = clearAnimation
    animations.set(id, animation)
  })
}
