import type { PersistedLayout } from '../../icon-grid/model'
import type { GridMeasurement } from '../contracts'

// A seed is scoped to one mounted grid, not a reusable geometry key. Legacy
// preview and live grids have no subscriber and retain geometry locking.
const probes = new WeakMap<PersistedLayout, (measurement: GridMeasurement) => void>()
export function observeGrid(seed: PersistedLayout, report: (measurement: GridMeasurement) => void) {
  probes.set(seed, report)
  return () => {
    probes.delete(seed)
  }
}
const navigation = new WeakMap<PersistedLayout, number>()
export function rememberContainer(seed: PersistedLayout, id: string | null) {
  if (!id) return
  const index =
    seed.scrollGroups?.findIndex(g => g.id === id) ??
    (/^page-\d+$/.test(id) ? Number(id.slice(5)) : -1)
  if (index >= 0) navigation.set(seed, index)
}
export function initialPage(seed?: PersistedLayout) {
  return seed ? (navigation.get(seed) ?? 0) : 0
}

export function gridProbe(seed?: PersistedLayout) {
  return seed && probes.get(seed)
}
