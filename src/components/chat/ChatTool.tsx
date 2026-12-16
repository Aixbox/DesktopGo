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

function resultSummary(text: string) {
  try {
    const { count, total, nextCursor, examples, grid, scope } = JSON.parse(text)
    if (Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(total)) {
      const end = nextCursor ?? total
      const range = translate('已读取第 {start}–{end} 项，共 {total} 项。', {
        start: end - count + 1,
        end,
        total,
      })
      return (
        <>
          <p>
            {range}
            {translate('模型收到每项的编号、名称及可用的类型、分类和位置信息。')}
          </p>
          {Array.isArray(examples) && examples.length > 0 && (
            <p>
              {examples.join(' · ')}
              {examples.length < count ? ' …' : ''}
            </p>
          )}
        </>
      )
    }
    if (!Array.isArray(grid?.rows) || !grid.rows.length) return null
    const cells = grid.rows.map((row: string) => row.split(' '))
    const width = Math.max(...cells.flat().map((key: string) => key.length))
    const lines = cells.map((row: string[], index: number) => {
      const number = String(grid.startRow + index).padStart(2)
      return number + '  ' + row.map(key => key.padStart(width)).join(' ')
    })
    const title =
      scope === 'scroll'
        ? '第 {page} 个网格 · {columns} 列 × {height} 行'
        : '第 {page} 页 · {columns} 列 × {height} 行'
    return (
      <>
        <p>{translate(title, grid)}</p>
        <p className="text-muted-foreground">{translate('i 图标 · f 文件夹 · w 组件 · . 空位')}</p>
        <pre className="overflow-x-auto font-mono">{lines.join('\n')}</pre>
        {grid.labels && (
          <p>
            {Object.entries(grid.labels)
              .map(pair => pair.join(' '))
              .join(' · ')}
          </p>
        )}
      </>
    )
  } catch {
    // Legacy or truncated tool records can still be read verbatim.
    return null
  }
}

function ToolResult({ text }: { text: string }) {
  const summary = resultSummary(text)
  if (!summary) return text
  return (
    <>
      {summary}
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          {translate('查看记录数据')}
        </summary>
        {text}
      </details>
    </>
  )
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
            <dd className="whitespace-pre-wrap break-words text-destructive">
              {failureReason(record.resultText)}
            </dd>
          </div>
        )}
        {record.argsText && (
          <div>
            <dt className="text-muted-foreground">{translate('调用参数')}</dt>
            <dd className="whitespace-pre-wrap break-all text-foreground/85">{record.argsText}</dd>
          </div>
        )}
        {!failed && record.resultText && (
          <div>
            <dt className="text-muted-foreground">{translate('执行结果')}</dt>
            <dd className="whitespace-pre-wrap break-all text-foreground/85">
              <ToolResult text={record.resultText} />
            </dd>
          </div>
        )}
      </dl>
    </details>
  )
}
