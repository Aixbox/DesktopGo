import { quarticOut } from '../domain/edgePagingPolicy'

interface PageMotionOptions {
  easing?: (progress: number) => number
  opacity?: { from: number; to: number }
}

// Position may overshoot, but the fade stops at its target.
function pageOpacity({ from, to }: { from: number; to: number }, progress: number) {
  return from + (to - from) * Math.max(0, Math.min(1, progress))
}

export function readPageOffset(node: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(node).left) || 0
}

export function pageOffsetFrames(
  from: number,
  to: number,
  { easing = quarticOut, opacity }: PageMotionOptions = {}
) {
  return Array.from({ length: 61 }, (_, index) => {
    const offset = index / 60
    const progress = easing(offset)
    const frame = { offset, left: `${from + (to - from) * progress}px` }
    return opacity ? { ...frame, opacity: pageOpacity(opacity, progress) } : frame
  })
}

/** Use physical left offsets on fixed-width layers so live folder blur stays in the viewport's paint space. */
export function writePageOffset(node: HTMLElement, x: number) {
  node.style.left = x === 0 ? '' : `${x}px`
}

/** WAAPI and the WebView fallback share the same position and fade curves. */
export function animatePageOffset(
  node: HTMLElement,
  from: number,
  to: number,
  duration: number,
  { easing = quarticOut, opacity }: PageMotionOptions = {}
) {
  let stopped = false
  let frame: number | null = null
  let animation: Animation | null = null
  let complete: () => void = () => undefined
  const finished = new Promise<void>(resolve => {
    complete = resolve
  })
  const write = (x: number, progress = 0) => {
    if (opacity) node.style.opacity = String(pageOpacity(opacity, progress))
    writePageOffset(node, x)
  }
  const finish = () => {
    if (stopped) return
    stopped = true
    write(to, 1)
    animation?.cancel()
    complete()
  }
  write(from)
  if (duration === 0 || (from === to && !opacity)) finish()
  else if (typeof node.animate === 'function') {
    const frames = pageOffsetFrames(from, to, { easing, opacity })
    animation = node.animate(frames, {
      duration,
      easing: 'linear',
      fill: 'both',
    })
    void animation.finished.then(finish, () => {
      if (!stopped) finish()
    })
  } else {
    const start = performance.now()
    const step = (now: number) => {
      if (stopped) return
      const elapsed = Math.min(1, (now - start) / duration)
      const progress = easing(elapsed)
      write(from + (to - from) * progress, progress)
      if (elapsed >= 1) finish()
      else frame = window.requestAnimationFrame(step)
    }
    frame = window.requestAnimationFrame(step)
  }
  return {
    finished,
    cancel() {
      if (stopped) return
      const x = readPageOffset(node)
      const alpha = opacity ? getComputedStyle(node).opacity : null
      stopped = true
      animation?.cancel()
      if (frame !== null) window.cancelAnimationFrame(frame)
      write(x)
      if (alpha !== null) node.style.opacity = alpha
      complete()
    },
  }
}
