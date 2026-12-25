import { invoke } from '@tauri-apps/api/core'
import { createCanonicalLayoutSnapshot } from '../domain/canonicalLayout'
import { validatePersistedLayout } from '../domain/layoutValidation'
import type { PersistedLayout } from '../model'
import type { LaunchpadLayoutScope } from './layoutStore'

const hashLayoutString = (value: string): string => {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

const buildIntegrityPayload = (layout: PersistedLayout) => ({
  version: 10,
  items: layout.items,
  slots: layout.slots ?? [],
  dockKeys: layout.dockKeys ?? [],
  pageSize: layout.pageSize,
  columns: layout.columns,
  coordinates: layout.coordinates,
  geometryKey: layout.geometryKey,
  scrollGroups: layout.scrollGroups,
  placements: layout.placements,
  folderProfileId: layout.folderProfileId,
  hotseatEntries: layout.hotseatEntries,
})

export const serializeLayoutForIntegrity = (layout: PersistedLayout): string =>
  JSON.stringify(buildIntegrityPayload(layout))

export const calculateLayoutChecksum = (layout: PersistedLayout): string =>
  hashLayoutString(serializeLayoutForIntegrity(layout))

export function encodeLayout(layout: PersistedLayout) {
  return JSON.stringify({
    ...buildIntegrityPayload(layout),
    revision: layout.revision,
    checksum: calculateLayoutChecksum(layout),
  })
}

export interface ResetBaseline {
  scope: LaunchpadLayoutScope
  raw: string | null
}

export function resetRevision(layout: PersistedLayout) {
  const { revision, checksum } = layout
  if (
    revision === undefined ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    revision >= Number.MAX_SAFE_INTEGER ||
    checksum !== calculateLayoutChecksum(layout)
  )
    throw new Error('布局已更改，请重新预览。')
  return revision
}

// Both queues must already be reserved. Send the exact observed bytes for CAS,
// plus the canonical integrity string so Rust never has to guess JS key order.
export async function commitResetPair(
  before: readonly ResetBaseline[],
  parse: (raw: string, scope: LaunchpadLayoutScope) => PersistedLayout
) {
  if (before.length !== 2) throw new Error('布局已更改，请重新预览。')
  const prepare = (scope: LaunchpadLayoutScope) => {
    const input = before.find(row => row.scope === scope)
    if (!input) throw new Error('布局已更改，请重新预览。')
    const { raw } = input
    const saved = raw === null ? null : parse(raw, scope)
    const expected = saved
      ? { state: 'present', raw, integrity: serializeLayoutForIntegrity(saved) }
      : { state: 'missing' }
    const layout = createCanonicalLayoutSnapshot({
      items: [],
      slots: [],
      dockKeys: [],
      revision: (saved ? resetRevision(saved) : 0) + 1,
    })
    if (!validatePersistedLayout(layout).valid) throw new Error('布局已更改，请重新预览。')
    return { scope, layout, entry: { expected, payload: encodeLayout(layout) } }
  }
  const paged = prepare('paged'),
    scroll = prepare('scroll')
  await invoke('set_layout_payloads', {
    entries: { action: 'resetLayouts', paged: paged.entry, scroll: scroll.entry },
  })
  return [paged, scroll]
}
