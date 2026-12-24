const STEP_DELTA = 70
const REPEAT_MS = 150
const GESTURE_GAP_MS = 260
const SPACED_PULSE_MS = 40

export type WheelPagePace = 'normal' | 'fast'

export interface WheelStep {
  direction: number
  pace: WheelPagePace
}

export interface PagedWheelSequence {
  lastAt: number
  delta: number
  equalPulses: number
  remainingDelta: number
  lastFullPulse: number | null
  accepted: { at: number; direction: number } | null
}

// WheelEvent has no device type. Look for spaced detents or a train of equal
// pulses, not a particular WebView pixel value. A fast, varying pixel stream
// (including its decaying tail) normally belongs to one trackpad gesture.
function isDiscreteRepeat(
  mode: number,
  gap: number,
  magnitude: number,
  lastFullPulse: number | null,
  equalPulses: number
) {
  if (mode !== 0) return true
  const spaced = gap >= SPACED_PULSE_MS
  if (magnitude < STEP_DELTA) return spaced && equalPulses >= 3
  // Compare against the last full tick: a tiny opposite delta in the
  // middle of a decay must not make the next sample look like acceleration.
  return (
    gap >= REPEAT_MS ||
    equalPulses >= 3 ||
    (spaced && lastFullPulse !== null && magnitude >= lastFullPulse)
  )
}

/** Only the paged grid repeats; sidebar groups keep their own gesture policy. */
export function accumulatePagedWheelInput(
  previous: PagedWheelSequence | null,
  delta: number,
  { timeStamp, deltaMode }: Pick<WheelEvent, 'timeStamp' | 'deltaMode'>
) {
  const gap = timeStamp - (previous?.lastAt ?? timeStamp)
  const active = gap >= 0 && gap < GESTURE_GAP_MS ? previous : null
  const direction = Math.sign(delta)
  const magnitude = Math.abs(delta)
  const sameDirection = active && Math.sign(active.delta) === direction
  const accumulated = (sameDirection ? active.remainingDelta : 0) + magnitude
  const reached = accumulated >= STEP_DELTA || deltaMode === 2
  const equalPulses = active && Math.abs(delta - active.delta) < 0.01 ? active.equalPulses + 1 : 1
  const lastFullPulse = active?.lastFullPulse ?? null

  // An opposite twitch can reset the sum but must not re-arm the original
  // direction. Only a full reverse step or a pause starts a new gesture.
  const accepted = active?.accepted ?? null
  const repeating = accepted?.direction === direction
  const elapsed = timeStamp - (accepted?.at ?? timeStamp)
  let step: WheelStep | null = null
  if (
    reached &&
    (!repeating ||
      (elapsed >= REPEAT_MS &&
        isDiscreteRepeat(deltaMode, gap, magnitude, lastFullPulse, equalPulses)))
  ) {
    step = { direction, pace: repeating && elapsed < GESTURE_GAP_MS ? 'fast' : 'normal' }
  }

  const sequence: PagedWheelSequence = {
    lastAt: timeStamp,
    delta,
    equalPulses,
    remainingDelta: reached ? 0 : accumulated,
    lastFullPulse: magnitude >= STEP_DELTA ? magnitude : lastFullPulse,
    accepted: step ? { direction, at: timeStamp } : accepted,
  }
  return { sequence, step }
}
