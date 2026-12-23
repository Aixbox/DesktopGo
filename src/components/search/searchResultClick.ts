import type { MouseEvent } from 'react'
import type { BestMatchItem } from '@/lib/search/bestMatch'
import type { SearchHit } from '@/lib/search/types'

export type SearchResultMenu = (event: MouseEvent, item: SearchHit | BestMatchItem) => void

export function searchResultClickHandlers(
  openOnDoubleClick: boolean,
  select: () => void,
  activate: () => void,
  openMenu?: (event: MouseEvent) => void
) {
  return {
    // Launchpad menu triggers handle the gesture themselves, including native
    // menus that stop propagation during capture. Select without activating.
    onContextMenuCapture: openMenu ? undefined : select,
    onContextMenu:
      openMenu &&
      ((event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        select()
        openMenu(event)
      }),
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (event.detail > 1) return
      select()
      if (!openOnDoubleClick) activate()
    },
    onDoubleClick: openOnDoubleClick ? activate : undefined,
  }
}
