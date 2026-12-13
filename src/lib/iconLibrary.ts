import type { DesktopIcon } from '../types'
import { invoke } from '@tauri-apps/api/core'

export interface IconLibraryDelta {
  revision: string
  order: string[]
  changed: DesktopIcon[]
}

/** Consumers without a base revision always receive all visible rows in order. */
export async function loadVisibleIcons(iconSize: number) {
  const page = await invoke<IconLibraryDelta>('get_icons', { iconSize })
  return page.changed
}

export function applyIconDelta(previous: DesktopIcon[], delta: IconLibraryDelta) {
  const byId = new Map(previous.map(icon => [icon.id, icon]))
  for (const icon of delta.changed) byId.set(icon.id, icon)
  let same = previous.length === delta.order.length
  const next = delta.order.map((id, index) => {
    const item = byId.get(id)
    if (!item) throw new Error('图标库版本已过期，请重新加载。')
    if (previous[index] !== item) same = false
    return item
  })
  return same ? previous : next
}
