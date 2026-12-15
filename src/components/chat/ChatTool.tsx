import { Check, ChevronRight, CircleAlert, Loader2, Wrench } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { AiToolCallRecord } from '@/lib/aiOrganizeSessions'
import { TOOL_LABELS } from './toolLabels'

interface ChatToolRecordProps {
  record: AiToolCallRecord
  /** true = 工具仍在执行。 */
  pending?: boolean
}

function ToolStatus({ record, pending }: ChatToolRecordProps) {
  const failed = record.state === 'error'
  const Icon = pending ? Loader2 : failed ? CircleAlert : record.resultText ? Check : Wrench
  return (
    <>
      <Icon
        aria-hidden="true"
        className={`size-3.5 shrink-0 ${pending ? 'accent-foreground motion-safe:animate-spin' : ''}`}
      />
      <span className="min-w-0 truncate">
        {translate(TOOL_LABELS[record.name] ?? (record.name || '工具调用'))}
      </span>
      {pending || failed ? (
        <span className="shrink-0 text-[11px]">{translate(pending ? '进行中' : '失败')}</span>
      ) : record.resultText ? (
        <span className="sr-only">{translate('工具调用已完成')}</span>
      ) : null}
    </>
  )
}

function failureReason(result?: string) {
  if (!result?.trim()) return translate('这条记录未保存失败原因。')
  try {
    const detail = JSON.parse(result)
    if (typeof detail?.error === 'string' && detail.error.trim()) return detail.error
    if (detail?.ok === false && Object.keys(detail).length === 1)
      return translate('工具未返回失败原因。')
  } catch {
    // Older calls can contain plain text instead of a structured tool result.
  }
  return result
}

/** Keep failed calls inspectable even when a legacy session only retained their status. */
export function ChatToolRecord({ record, pending = false }: ChatToolRecordProps) {
  const failed = record.state === 'error'
  const row = `flex min-h-6 w-fit max-w-full items-center gap-1.5 text-xs leading-5 ${failed ? 'text-destructive' : 'text-muted-foreground'}`
  const status = <ToolStatus record={record} pending={pending && !failed} />
  if (!failed && !record.argsText && !record.resultText) return <div className={row}>{status}</div>

  return (
    <details className="group/tool min-w-0">
      <summary
        className={`${row} -ml-1 cursor-pointer list-none rounded px-1 transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden`}
      >
        {status}
        <ChevronRight
          aria-hidden="true"
          className="size-3 shrink-0 motion-safe:transition-transform group-open/tool:rotate-90"
        />
      </summary>
      <dl className="ml-[7px] mt-1 select-text space-y-2 border-l border-border py-1 pl-3 text-xs leading-5">
        {failed && (
          <div>
            <dt className="text-muted-foreground">
              {translate('失败原因')} · <code>{record.name}</code>
            </dt>
            <dd className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-destructive">
              {failureReason(record.resultText)}
            </dd>
          </div>
        )}
        {record.argsText && (
          <div>
            <dt className="text-muted-foreground">{translate('调用参数')}</dt>
            <dd className="max-h-24 overflow-y-auto whitespace-pre-wrap break-all text-foreground/85">
              {record.argsText}
            </dd>
          </div>
        )}
        {!failed && record.resultText && (
          <div>
            <dt className="text-muted-foreground">{translate('执行结果')}</dt>
            <dd className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all text-foreground/85">
              {record.resultText}
            </dd>
          </div>
        )}
      </dl>
    </details>
  )
}
