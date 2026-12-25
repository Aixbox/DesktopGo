import type { OperationContext } from '../contracts'

export const previewMessages = { 确认方案: 'Review plan' }
export type EntryTarget = { kind: 'icon' | 'group' | 'folder'; id: string }
export type LaunchpadEntry = Pick<
  OperationContext,
  'layoutMode' | 'containerId' | 'selectedIds' | 'source'
> & {
  entryId: string
  kind: EntryTarget['kind'] | 'selection' | 'background'
}

/** A hint, never authority. W08 resolves these IDs against the current catalog,
 * including protected objects and missing IDs, before constructing a scope. */
export function captureEntry(
  layoutMode: LaunchpadEntry['layoutMode'],
  container: string | null,
  selection: readonly string[],
  target?: EntryTarget
): LaunchpadEntry {
  const multi =
    selection.length && (!target || (target.kind === 'icon' && selection.includes(target.id)))
  const selectedIds = multi ? [...new Set(selection)] : target ? [target.id] : []
  return {
    entryId: crypto.randomUUID(),
    layoutMode,
    selectedIds,
    kind: multi ? 'selection' : (target?.kind ?? 'background'),
    source: multi ? 'selection' : 'launchpad',
    containerId: !multi && target && target.kind !== 'icon' ? target.id : container,
  }
}

export function askAssistant(kind: EntryTarget['kind'], id: string) {
  window.dispatchEvent(
    new CustomEvent<EntryTarget>('desktopgo:ask-assistant', { detail: { kind, id } })
  )
}

export function activeContainer(mode: LaunchpadEntry['layoutMode']) {
  return mode === 'scroll'
    ? (document
        .querySelector('[data-scroll-group-id] [aria-current="page"]')
        ?.closest<HTMLElement>('[data-scroll-group-id]')?.dataset.scrollGroupId ?? null)
    : (document.querySelector<HTMLElement>('[data-ai-page]')?.dataset.aiPage ?? null)
}
