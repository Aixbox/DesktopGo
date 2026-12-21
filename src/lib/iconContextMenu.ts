import type { IconContextMenuMode } from '@/types'

export function shouldOpenCustomIconContextMenu(
  mode: IconContextMenuMode,
  { shiftKey, ctrlKey, altKey }: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'altKey'>
) {
  const invert = shiftKey || ctrlKey || altKey
  return mode === 'custom' ? !invert : invert
}
