export interface SearchKeyInput {
  key: string
  activeIndex: number
  resultCount: number
}

export type SearchKeyAction = 'dismiss' | 'move' | 'choose' | null

export function getSettingsSearchKeyAction({ key, activeIndex, resultCount }: SearchKeyInput): {
  action: SearchKeyAction
  activeIndex: number
} {
  if (key === 'Escape') return { action: 'dismiss', activeIndex }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (resultCount === 0) return { action: null, activeIndex }
    const direction = key === 'ArrowDown' ? 1 : -1
    return {
      action: 'move',
      activeIndex: (activeIndex + direction + resultCount) % resultCount,
    }
  }
  if (key === 'Enter' && resultCount > activeIndex) return { action: 'choose', activeIndex }
  return { action: null, activeIndex }
}
