import type { AppLanguage } from '../../../../types'
import { pageIconAudit, type AuditReport } from './audit'
import { iconAuditMessages } from './messages'

/** Display names stay in the local UI; selecting a row never approves an action. */
export function IconAuditResults({
  report,
  language,
  offset,
  onPage,
  displayName,
  selection,
}: {
  report: AuditReport
  language: AppLanguage
  offset: number
  onPage: (offset: number) => void
  displayName?: (id: string) => string | undefined
  selection?: { ids: ReadonlySet<string>; onChange: (id: string, checked: boolean) => void }
}) {
  const text = iconAuditMessages[language]
  const size = 20
  const page = pageIconAudit(report, offset, size)
  if (page.status !== 'ok') return <p role="status">{text[page.status]}</p>
  const label = (id: string) => displayName?.(id) || id
  return (
    <section
      className="space-y-3 rounded-card border border-border bg-card p-4 text-sm"
      aria-label={text.title}
    >
      <h3 className="font-semibold">{text.title}</h3>
      <p role="status">
        {text.checked}: {page.checked} · {text.total}: {page.total}
      </p>
      {!page.total && <p>{page.checked ? text.empty : text.none}</p>}
      <ul className="max-h-80 divide-y divide-border overflow-y-auto" key={offset}>
        {page.findings.map(item => (
          <li className="space-y-1 py-2" key={`${item.kind}:${item.id}`}>
            <label className="flex items-center gap-2 break-all">
              {selection && (
                <input
                  type="checkbox"
                  checked={selection.ids.has(item.id)}
                  onChange={event => selection.onChange(item.id, event.currentTarget.checked)}
                />
              )}
              <strong>{text[item.kind]}</strong> <bdi>{label(item.id)}</bdi>
            </label>
            {item.kind === 'suspected_duplicate' && (
              <p>
                {text.group}: <bdi>{label(item.groupId)}</bdi> · {item.groupId}
              </p>
            )}
            <p className="text-xs leading-5 text-muted-foreground">
              {text[item.reason]} {text[item.next]}
            </p>
          </li>
        ))}
      </ul>
      {page.total > size && (
        <div className="flex justify-between">
          <button
            type="button"
            disabled={!offset}
            onClick={() => onPage(Math.max(0, offset - size))}
          >
            {text.previous}
          </button>
          <button
            type="button"
            disabled={page.nextOffset === null}
            onClick={() => {
              if (page.nextOffset !== null) onPage(page.nextOffset)
            }}
          >
            {text.next}
          </button>
        </div>
      )}
    </section>
  )
}
