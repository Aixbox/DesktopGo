import { Check, Copy, RefreshCw } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { useCopyText } from '../ui/useCopyText'

interface AiMessageActionsProps {
  content: string
  failed?: boolean
  /** 最后一条消息常显，其余悬停显示（ChatGPT 行为）。 */
  alwaysVisible?: boolean
  onRegenerate: () => void
}

export function AiMessageActions({
  content,
  failed = false,
  alwaysVisible = false,
  onRegenerate,
}: AiMessageActionsProps) {
  const { copied, copy } = useCopyText(content)
  const regenerateLabel = translate(failed ? '重试' : '重新生成')

  return (
    <div
      className={`mt-1 flex items-center gap-0.5 transition-opacity ${
        alwaysVisible ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      }`}
    >
      <button
        type="button"
        onClick={copy}
        disabled={copied}
        aria-label={translate('复制')}
        title={translate('复制')}
        className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-300" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
      <button
        type="button"
        onClick={onRegenerate}
        aria-label={regenerateLabel}
        title={regenerateLabel}
        className="flex h-6 items-center justify-center gap-1 rounded-sm px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        {failed ? <span className="text-[11px]">{regenerateLabel}</span> : null}
      </button>
    </div>
  )
}
