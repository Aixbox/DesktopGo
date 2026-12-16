import type { DesktopIcon } from '@/types'
import type { WindowFrame } from '../ui/useWindowFrame'
import type { AiOrganizePanelRunState } from './useAiOrganizeRunState'

export interface AiOrganizePanelProps {
  frame: WindowFrame
  open?: boolean
  visible?: boolean
  icons: DesktopIcon[]
  customNames: Record<string, string>
  onRunStateChange?: (state: AiOrganizePanelRunState) => void
  onApplied: () => void | Promise<void>
}

export interface AiOrganizePanelHandle {
  applyPreview: () => void
  showPreview: (id: string) => void
}
