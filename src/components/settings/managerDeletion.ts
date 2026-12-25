import { invoke } from '@tauri-apps/api/core'
import { peekSetting } from '../../lib/settingsStore'
import { hiddenIcons } from '../../lib/hiddenIcons'
import type { IconManagerItem, InvalidIconEntry } from '../../types'

export type Policy = [boolean, boolean]
export async function deletionPolicy(): Promise<Policy> {
  const all = await peekSetting('deleteIconSourceFile')
  const added = await peekSetting('deleteNewFileSource')
  if (typeof all !== 'boolean' || typeof added !== 'boolean') throw Error('conflict')
  return [all, added]
}
export function recycles(row: IconManagerItem, policy: Policy) {
  return (
    !!row.path &&
    !['website', 'special'].includes(row.item_type) &&
    (policy[0] || (policy[1] && row.origin === 'new'))
  )
}

// Settings only. Bind displayed rows, policy and visibility to the same native
// snapshot on each side of the prompt; never fall back to legacy deletion.
export async function readDeletion(
  mode: 'managerSingle' | 'managerBulk' | 'invalid',
  rows: readonly (IconManagerItem | InvalidIconEntry)[],
  policy: Policy,
  access?: string
) {
  if (
    !rows.length ||
    (mode === 'managerSingle' && rows.length !== 1) ||
    (mode === 'invalid' && access) ||
    rows.some(r => r.hidden !== !!access || 'reason' in r !== (mode === 'invalid')) ||
    new Set(rows.map(r => r.id)).size !== rows.length ||
    hiddenIcons.snapshot().access !== access
  )
    return null
  const items = rows.map(r =>
    Object.freeze({
      id: r.id,
      name: r.name,
      path: r.path,
      targetPath: r.target_path,
      ...('reason' in r ? { reason: r.reason } : { itemType: r.item_type, origin: r.origin }),
      preserveSourceFiles: mode !== 'managerSingle' || 'reason' in r || !recycles(r, policy),
    })
  )
  const manualBatch = Object.freeze({
    mode,
    hidden: !!access,
    policy: Object.freeze([...policy]),
    items: Object.freeze(items),
  })
  const grant = access ? { access } : {}
  const data = await invoke<{ managed_versions?: Record<string, string> }>('get_icons', {
    iconSize: 64,
    manualSnapshot: manualBatch,
    ...grant,
  })
  const expectedBatch = data.managed_versions?.['']
  if (
    typeof expectedBatch !== 'string' ||
    !/^[a-f0-9]{64}$/.test(expectedBatch) ||
    hiddenIcons.snapshot().access !== access
  )
    return null
  return { manualBatch, expectedBatch, ...grant }
}
export type Deletion = NonNullable<Awaited<ReturnType<typeof readDeletion>>>
export async function commitDeletion(snapshot: Deletion) {
  if (hiddenIcons.snapshot().access !== snapshot.access) throw Error('denied')
  const { items } = snapshot.manualBatch
  const affected = await invoke<number>('delete_icons', {
    ...snapshot,
    targets: items.map(({ id }) => ({ id })),
    preserveSourceFiles: items.every(i => i.preserveSourceFiles),
  })
  if (affected !== items.length) throw Error('conflict')
  return affected
}
