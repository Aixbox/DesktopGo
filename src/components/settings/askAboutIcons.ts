import { peekSetting } from '../../lib/settingsStore'
import { hiddenIcons } from '../../lib/hiddenIcons'
import type { IconManagerItem } from '../../types'
import { sendResourceEntry } from '../ai/conversation/resourceEntry'
import { publicLibraryVersion } from './iconManagerApproval'

export async function askAboutIcons(
  rows: IconManagerItem[],
  libraryVersion: string | null,
  open: () => Promise<void>
) {
  if (
    !libraryVersion ||
    !rows.length ||
    rows.some(i => i.hidden || i.hiddenEntry || i.item_type === 'special')
  )
    return false
  const selectedIds = rows.map(i => i.id)
  try {
    const layoutMode = await peekSetting('launchpadGridViewMode')
    if (
      !layoutMode ||
      (await publicLibraryVersion()) !== libraryVersion ||
      hiddenIcons.snapshot().access
    )
      return false
    return await sendResourceEntry(
      {
        source: 'library',
        kind: 'resources',
        containerId: null,
        layoutMode,
        selectedIds,
        libraryVersion,
      },
      open
    )
  } catch {
    return false
  }
}
