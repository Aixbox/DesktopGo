import type { RefObject } from 'react'
import { History, Plus } from 'lucide-react'

interface AiOrganizePanelHeaderActionsProps {
  historyButtonRef: RefObject<HTMLButtonElement | null>
  historyExpanded: boolean
  isBusy: boolean
  historyLabel: string
  newChatLabel: string
  onToggleHistory: () => void
  onNewSession: () => void
}

export const AiOrganizePanelHeaderActions = ({
  historyButtonRef,
  historyExpanded,
  isBusy,
  historyLabel,
  newChatLabel,
  onToggleHistory,
  onNewSession,
}: AiOrganizePanelHeaderActionsProps) => {
  return (
    <div
      data-no-window-drag="true"
      className="flex shrink-0 cursor-default items-center gap-1 border-r border-border pr-3"
    >
      <button
        ref={historyButtonRef}
        type="button"
        aria-label={historyLabel}
        title={historyLabel}
        onClick={onToggleHistory}
        className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-button transition-colors ${
          historyExpanded
            ? 'bg-primary/10 accent-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
        }`}
      >
        <History className="h-4 w-4" />
      </button>
      <button
        type="button"
        aria-label={newChatLabel}
        title={newChatLabel}
        onClick={onNewSession}
        disabled={isBusy}
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-button text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  )
}
