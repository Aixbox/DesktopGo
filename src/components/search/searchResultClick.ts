import type { MouseEvent } from 'react'

export function searchResultClickHandlers(
  openOnDoubleClick: boolean,
  select: () => void,
  activate: () => void
) {
  return {
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (event.detail > 1) return
      select()
      if (!openOnDoubleClick) activate()
    },
    onDoubleClick: openOnDoubleClick ? activate : undefined,
  }
}
