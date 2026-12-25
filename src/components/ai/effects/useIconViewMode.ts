import { useLayoutEffect, useRef } from 'react'
import type { IconManagerViewMode } from '../../../types/index'
import { peekSetting, setSetting } from '../../../lib/settingsStore'
import { listenIconView } from './iconView'
import { editing } from './sync'

/** Expose the committed React selection, never a render in progress or a
 * provisional default. Local UI changes own the view until persistence settles. */
export function useIconViewMode(
  mode: IconManagerViewMode,
  setMode: (mode: IconManagerViewMode) => void,
  blocked: boolean
) {
  const live = useRef({
    mode,
    initialized: false,
    initial: null as IconManagerViewMode | null,
    blocked: true,
    saving: false,
    generation: 0,
  })
  useLayoutEffect(() => {
    const state = live.current
    if (state.blocked !== blocked) state.generation++
    state.blocked = blocked
    state.mode = mode
    if (state.initial === mode) state.initialized = true
  }, [blocked, mode])
  useLayoutEffect(() => {
    const state = live.current
    let disposed = false
    void peekSetting('iconManagerViewMode')
      .then(value => {
        if (disposed || value === null || state.saving || state.initialized) return
        state.initial = value
        if (value === state.mode) state.initialized = true
        else setMode(value)
      })
      .catch(() => {
        /* absent or invalid settings remain unobservable */
      })
    const stop = listenIconView(() => {
      if (disposed || state.blocked || state.saving || !state.initialized || editing()) return null
      return { mode: state.mode, generation: state.generation }
    }, setMode)
    return () => {
      disposed = true
      state.generation++
      stop?.()
    }
  }, [setMode])
  function change(next: IconManagerViewMode) {
    const state = live.current
    if (state.saving || next === state.mode) return
    const previous = state.mode
    state.generation++
    state.saving = true
    setMode(next)
    void setSetting('iconManagerViewMode', next)
      .then(() => {
        state.initialized = true
      })
      .catch(() => {
        setMode(previous)
      })
      .finally(() => {
        state.saving = false
        state.generation++
      })
  }
  return change
}
