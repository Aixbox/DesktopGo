import { Loader2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { TOOL_LABELS } from '../chat/toolLabels'
import { TextShimmer } from '../chat/TextShimmer'
import { formatAiDuration } from './aiOrganizePanelModel'
import type { emptyReply } from './aiReplyStream'

type Activity = Pick<ReturnType<typeof emptyReply>, 'active' | 'toolName'>

const labels = {
  waiting: '正在等待模型响应',
  preparing: '正在准备工具调用',
  reasoning: '正在思考',
  answer: '正在生成回复',
  review: '正在分析工具结果',
  compacting: '正在压缩上下文',
}

function statusText({ active, toolName }: Activity) {
  const tool = toolName && TOOL_LABELS[toolName]
  if (active === 'review' && tool)
    return translate('正在分析结果：{action}', { action: translate(tool) })
  if (active !== 'tool') return translate(labels[active])
  return tool
    ? translate('正在执行：{action}', { action: translate(tool) })
    : translate('正在准备工具调用')
}

export function AiTaskStatus({ reply, elapsedMs }: { reply: Activity; elapsedMs: number }) {
  return (
    <div className="flex h-8 shrink-0 select-none items-center gap-2 px-1 text-xs text-muted-foreground">
      <Loader2
        aria-hidden="true"
        className="accent-foreground size-3.5 shrink-0 motion-safe:animate-spin"
      />
      <span role="status" aria-atomic="true" className="min-w-0 truncate">
        <TextShimmer>{statusText(reply)}</TextShimmer>
      </span>
      {elapsedMs >= 1000 && (
        <span className="shrink-0 tabular-nums">· {formatAiDuration(elapsedMs)}</span>
      )}
    </div>
  )
}
