import { cubicBezier } from 'framer-motion/dom'
import {
  COLOROS_MOTION,
  MOTION_SPRING_BEZIER,
  MOTION_SPRING_EASING,
  PAGE_SLIDE_MS,
} from '../constants'
import type { WheelPagePace } from './pagedWheelInput'

/**
 * Motion values shared by the paged and scrollable launchpad surfaces.
 *
 * The Android implementation keeps these values in profile resources. Keeping
 * them in one domain module gives the React views a single source of truth and
 * lets reduced-motion users remove time from an animation without changing
 * the resulting layout snapshot.
 */
export const LAUNCHPAD_MOTION_TOKENS = {
  pageSnapMs: COLOROS_MOTION.pageSnapMs,
  workspacePageSnapMs: COLOROS_MOTION.workspacePageSnapMs,
  largeScreenPageSnapMs: COLOROS_MOTION.largeScreenPageSnapMs,
  largeScreenWorkspacePageSnapMs: COLOROS_MOTION.largeScreenWorkspacePageSnapMs,
  adjacentScreenDropMs: COLOROS_MOTION.adjacentScreenDropMs,
  workspaceReorderAlarmMs: COLOROS_MOTION.workspaceReorderAlarmMs,
  folderReorderAlarmMs: COLOROS_MOTION.folderReorderAlarmMs,
  folderDropMs: COLOROS_MOTION.folderDropMs,
  spring: COLOROS_MOTION.spring,
  easing: MOTION_SPRING_EASING,
} as const

/** Resolve a duration without changing the state transition itself. */
export const resolveMotionDuration = (durationMs: number, reducedMotion: boolean): number =>
  reducedMotion ? 0 : Math.max(0, durationMs)

// The v1.0.9 spring travels 1.12% past the destination before settling within 280 ms.
const slideEasing = cubicBezier(...MOTION_SPRING_BEZIER)

export function pageSlideProgress(progress: number): number {
  return slideEasing(Math.max(0, Math.min(1, progress)))
}

export function resolvePageSlideDuration(
  release?: { width: number; offset: number } | null,
  wheelPace?: WheelPagePace | null
) {
  if (!release && wheelPace) return wheelPace === 'fast' ? 170 : 240
  if (!release || release.width <= 0) return PAGE_SLIDE_MS
  const remaining = 1 - Math.abs(release.offset) / release.width
  return remaining <= 0 ? 0 : Math.max(120, PAGE_SLIDE_MS * remaining)
}

/**
 * Browser-safe reduced-motion detection for imperative animation code.
 * React views should prefer framer-motion's useReducedMotion hook, while
 * domain/animation helpers can use this function without depending on React.
 */
export const prefersReducedMotion = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
