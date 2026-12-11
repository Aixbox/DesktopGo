import type { DesktopIcon, IconManagerItem, InvalidIconEntry } from '@/types'

/** Reuse the manager's already-loaded icon cache for each scan result. */
export function resolveInvalidIconArtwork(
  entry: InvalidIconEntry,
  cachedIcon?: IconManagerItem,
  failedArtworkSource = ''
): DesktopIcon {
  const icon = cachedIcon ?? {
    id: entry.id,
    name: entry.name,
    path: entry.path,
    target_path: entry.target_path,
    icon_base64: '',
    item_type: 'file' as const,
    origin: 'import' as const,
  }

  return {
    ...icon,
    id: entry.id,
    name: entry.name,
    path: entry.path,
    target_path: entry.target_path,
    icon_base64: icon.icon_base64 === failedArtworkSource ? '' : icon.icon_base64,
  }
}
