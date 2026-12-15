export function hasTranscriptSelection(container: HTMLElement) {
  const selection = container.ownerDocument.getSelection()
  return Boolean(selection && !selection.isCollapsed && container.contains(selection.anchorNode))
}

const TURN_INSET = 16

export function nextMarker(key: string, index: number, count: number) {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowUp') return Math.max(0, index - 1)
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1)
}

export function turnScrollTop(view: HTMLElement, anchor: HTMLElement) {
  const position =
    view.scrollTop +
    anchor.getBoundingClientRect().top -
    view.getBoundingClientRect().top -
    TURN_INSET
  return Math.max(0, Math.min(position, view.scrollHeight - view.clientHeight))
}

export function activeTurnIndex(view: HTMLElement, anchors: HTMLElement[]) {
  if (anchors.length === 0) return -1
  if (view.scrollHeight - view.clientHeight - view.scrollTop <= 1) return anchors.length - 1
  const edge = view.getBoundingClientRect().top + TURN_INSET + 1
  let start = 0
  let end = anchors.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (anchors[middle].getBoundingClientRect().top <= edge) start = middle + 1
    else end = middle
  }
  return Math.max(0, start - 1)
}

export interface AiOrganizeComposerKeyInput {
  key: string
  ctrlKey: boolean
  shiftKey: boolean
  isComposing: boolean
  composerValue: string
  hasComposerCommand: boolean
}

export type AiOrganizeComposerKeyAction = 'default' | 'remove-command' | 'send'

export const resolveAiOrganizeComposerKeyAction = ({
  key,
  shiftKey,
  isComposing,
  composerValue,
  hasComposerCommand,
}: AiOrganizeComposerKeyInput): AiOrganizeComposerKeyAction => {
  if (key === 'Backspace' && composerValue.length === 0 && hasComposerCommand) {
    return 'remove-command'
  }

  if (key === 'Enter' && !shiftKey && isComposing !== true) return 'send'

  return 'default'
}
