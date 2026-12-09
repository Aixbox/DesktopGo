import { quarticOut } from '../domain/edgePagingPolicy'

export function readPageOffset(node: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(node).left) || 0
}

export function pageOffsetFrames(
  from: number,
  to: number
): Array<{ offset: number; left: string }> {
  return Array.from({ length: 61 }, (_, index) => {
    const offset = index / 60
    const x = from + (to - from) * quarticOut(offset)
    return { offset, left: `${x}px` }
  })
}

/** Use physical left offsets on fixed-width layers so live folder blur stays in the viewport's paint space. */
export function writePageOffset(node: HTMLElement, x: number) {
  node.style.left = x === 0 ? '' : `${x}px`
}

/** WAAPI and old WebView fallback share the same non-overshooting curve. */
export function animatePageOffset(
  node: HTMLElement,
  from: number,
  to: number,
  duration: number,
  opacity?: { from: number; to: number }
) {
  let stopped = false
  let frame: number | null = null
  let animation: Animation | null = null
  let complete: () => void = () => undefined
  const finished = new Promise<void>(resolve => {
    complete = resolve
  })
  const write = (x: number, progress = 0) => {
    if (opacity) node.style.opacity = String(opacity.from + (opacity.to - opacity.from) * progress)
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
    const frames = pageOffsetFrames(from, to).map(frame =>
      opacity
        ? {
            ...frame,
            opacity: opacity.from + (opacity.to - opacity.from) * quarticOut(frame.offset),
          }
        : frame
    )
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
      const t = Math.min(1, (now - start) / duration)
      write(from + (to - from) * quarticOut(t), quarticOut(t))
      if (t >= 1) finish()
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
