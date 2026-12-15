import type { RefObject } from 'react'
import { History, Plus, Settings2 } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '@/lib/i18n'
import { useToast } from '../ui/toast'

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
  const toast = useToast()
  const openModelSettings = async () => {
    try {
      await invoke('create_settings_window', { returnToMain: false, tab: 'ai' })
      await invoke('activate_settings_window')
    } catch (error) {
      toast.error(translate('无法打开模型配置：{error}', { error: String(error) }))
    }
  }
  return (
    <div
      data-no-window-drag="true"
      className="flex shrink-0 cursor-default items-center gap-1 border-r border-border pr-3"
    >
      <button
        type="button"
        aria-label={translate('模型配置')}
        title={translate('模型配置')}
        onClick={() => void openModelSettings()}
        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-button px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Settings2 aria-hidden="true" className="size-4" />
        <span className="hidden min-[540px]:inline">{translate('模型配置')}</span>
      </button>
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
