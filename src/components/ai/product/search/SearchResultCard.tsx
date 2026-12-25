import { useState } from 'react'
import { getSearchFilterLabel } from '../../../../lib/search/filters'
import { getSearchSortLabel } from '../../../../lib/search/sorts'
import type { ActionDiff } from '../../plans/index'
import { searchMessages } from './messages'
import { keys, parseDiff } from './options'
import type { SearchView } from './service'

type Language = keyof typeof searchMessages
interface Props {
  language: Language
  view: SearchView
  onReview: (pageId: string, rowId: string) => void
  onCancel: () => void
  busy?: boolean
  readOnly?: boolean
}

/** Keep the path exclusively in this trusted view, not the model transcript. */
export function SearchResultCard({ language, view, onReview, onCancel, busy, readOnly }: Props) {
  const t = searchMessages[language]
  const [selected, setSelected] = useState('')
  const row = view.rows.find(r => r.id === selected)
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm">
      <strong>{t.local}</strong>
      {!view.rows.length && <p>{t.empty}</p>}
      <ol className="max-h-72 space-y-1 overflow-y-auto">
        {view.rows.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              className="w-full rounded-md p-2 text-left hover:bg-accent aria-pressed:bg-accent disabled:opacity-70"
              disabled={busy || readOnly || item.kind === 'unsupported'}
              aria-pressed={selected === item.id}
              onClick={() => setSelected(item.id)}
            >
              {view.offset + index + 1}. <bdi>{item.name}</bdi> · {t[item.kind]}
              <bdi dir="ltr" className="block break-all text-xs text-muted-foreground">
                {item.path}
              </bdi>
              {item.ambiguous && <span className="text-xs text-amber-600">{t.ambiguous}</span>}
            </button>
          </li>
        ))}
      </ol>
      {view.more && <p className="text-xs text-muted-foreground">{t.more}</p>}
      {row && <p>{t.warning}</p>}
      <div className="flex justify-end gap-3">
        <button type="button" onClick={onCancel}>
          {t.cancel}
        </button>
        {row && !readOnly && (
          <button
            type="button"
            className="rounded-md bg-primary px-3 py-1 text-primary-foreground"
            disabled={busy}
            onClick={() => onReview(view.pageId, row.id)}
          >
            {t.review}
          </button>
        )}
      </div>
    </section>
  )
}

export function SearchPreferencePreview({
  language,
  diff,
}: {
  language: Language
  diff: ActionDiff
}) {
  const t = searchMessages[language]
  const change = parseDiff(diff)
  if (!change) return <p role="alert">{t.conflict}</p>
  const label = (value: typeof change.before, k: keyof typeof change.before) => {
    if (k === 'defaultFilter' && value.defaultFilter)
      return getSearchFilterLabel(value.defaultFilter)
    if (k === 'sortBy' && value.sortBy) return getSearchSortLabel(value.sortBy)
    const v = value[k]
    return typeof v === 'boolean' ? (v ? t.on : t.off) : String(v)
  }
  return (
    <section className="space-y-2 rounded-xl border border-border p-3 text-sm">
      <strong>{t.save}</strong>
      {keys(change.after).map(k => (
        <p key={k}>
          {t[k]}: {label(change.before, k)} → {label(change.after, k)}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">{t.effective}</p>
    </section>
  )
}
