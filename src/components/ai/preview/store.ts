import { createContext, useContext, useMemo } from 'react'
import { useIconStore as useLive } from '../../../stores/iconStore'
import type { PublicSettings } from '../contracts'

type Store = ReturnType<typeof useLive.getState>
type Overlay = Partial<
  Pick<
    PublicSettings,
    | 'iconSize'
    | 'titleLineCount'
    | 'windowMode'
    | 'dockEnabled'
    | 'launchpadGridViewMode'
    | 'iconOpacity'
    | 'iconCornerRadius'
  >
>
export const PreviewSettings = createContext<Overlay | null>(null)
const noLaunch = async () => {}

/** Cache per Zustand snapshot so useSyncExternalStore always sees stable objects.
 * Only descendants of a preview see the overlay. Never mutate the live store. */
export function previewReader(overlay: Overlay | null) {
  const cache = new WeakMap<Store, Store>()
  return (state: Store) => {
    if (!overlay) return state
    const existing = cache.get(state)
    if (existing) return existing
    const projected = { ...state, ...overlay, launchApp: noLaunch }
    cache.set(state, projected)
    return projected
  }
}
export function useIconStore<T = Store>(select?: (state: Store) => T): T {
  const overlay = useContext(PreviewSettings)
  const read = useMemo(() => previewReader(overlay), [overlay])
  return useLive<T>(
    !overlay && select ? select : state => (select ? select(read(state)) : (read(state) as T))
  )
}
