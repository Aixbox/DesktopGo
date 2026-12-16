import { useEffect } from 'react'
import type { AiOrganizeSnapshot } from '@/lib/aiOrganizeSessions'
import type { AiOrganizePhase } from './aiOrganizePanelModel'

interface PlanSelection {
  snapshots: AiOrganizeSnapshot[]
  selectedId: string
  selecting: boolean
}

export interface AiOrganizePanelRunState extends PlanSelection {
  canApply: boolean
  syncing: boolean
  applying: boolean
  showPlanControls: boolean
}

export function useAiOrganizeRunState(
  phase: AiOrganizePhase,
  applicableGroupCount: number,
  onChange: ((state: AiOrganizePanelRunState) => void) | undefined,
  {
    snapshots,
    activeId,
    selecting,
    previewReady,
  }: {
    snapshots: AiOrganizeSnapshot[]
    activeId: string | null
    selecting: boolean
    previewReady: boolean
  }
) {
  useEffect(() => {
    // An idle conversation offers its newest saved plan without reopening an
    // explicitly dismissed preview or allowing a commit before validation.
    const selectedId = activeId ?? snapshots[snapshots.length - 1]?.id ?? ''
    const previewing = phase === 'preview' && Boolean(activeId) && applicableGroupCount > 0
    onChange?.({
      canApply: !selecting && previewing && previewReady,
      syncing: previewing && !previewReady,
      applying: phase === 'applying',
      showPlanControls: phase !== 'loading' && snapshots.length > 0,
      snapshots,
      selectedId,
      selecting,
    })
  }, [applicableGroupCount, onChange, phase, snapshots, activeId, selecting, previewReady])
}
