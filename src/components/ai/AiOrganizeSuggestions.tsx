import { PromptSuggestion } from '@/components/chat/PromptSuggestion'
import { getPromptPresets } from './aiOrganizePanelModel'

interface AiOrganizeSuggestionsProps {
  onSelectPreset: (prompt: string, label: string) => void
}

export function AiOrganizeSuggestions({ onSelectPreset }: AiOrganizeSuggestionsProps) {
  return (
    <PromptSuggestion
      items={getPromptPresets()}
      onSelect={item => onSelectPreset(item.prompt, item.title)}
    />
  )
}
