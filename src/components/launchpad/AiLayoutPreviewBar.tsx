import { getCurrentWindow } from '@tauri-apps/api/window'
import { LayoutGrid } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { Button } from '../ui/button'
import { useToast } from '../ui/toast'

interface AiLayoutPreviewBarProps {
  id: string
  planNumber?: number
  onDismiss: () => void
  onEdit: () => void
}

export function AiLayoutPreviewBar({ id, planNumber, onDismiss, onEdit }: AiLayoutPreviewBarProps) {
  const toast = useToast()
  const apply = async () => {
    try {
      await getCurrentWindow().emitTo('ai', 'desktopgo:apply-preview', id)
    } catch (error) {
      toast.error(String(error))
    }
  }
  return (
    <div
      className="launchpad-search-bar ai-layout-preview-bar launchpad-glass-panel launchpad-material-surface flex h-11 items-center gap-2 rounded-full pl-4 pr-1.5 text-foreground/90"
      data-no-window-drag="true"
    >
      <LayoutGrid aria-hidden="true" className="size-4 shrink-0" />
      <span role="status" className="min-w-0 flex-1 truncate text-sm font-medium">
        {translate('AI 布局预览')}
        {planNumber && <> · {translate('第 {index} 版', { index: planNumber })}</>}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="text-inherit hover:bg-current/10 hover:text-inherit"
        onClick={onDismiss}
      >
        {translate('退出预览')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-inherit hover:bg-current/10 hover:text-inherit"
        onClick={onEdit}
      >
        {translate('继续调整')}
      </Button>
      <Button size="sm" className="rounded-full [text-shadow:none]" onClick={apply}>
        {translate('应用布局')}
      </Button>
    </div>
  )
}
