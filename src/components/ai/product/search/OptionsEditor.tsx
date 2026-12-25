import { useState } from 'react'
import { SEARCH_FILTERS, getSearchFilterLabel } from '../../../../lib/search/filters'
import { SEARCH_SORT_OPTIONS, getSearchSortLabel } from '../../../../lib/search/sorts'
import { searchMessages } from './messages'
import { preferenceKeys, type PublicPreferences } from './options'

export function OptionsEditor({
  language,
  blocked,
  call,
}: {
  language: 'zh' | 'en'
  blocked: boolean
  call: (id: string, args?: unknown) => Promise<unknown>
}) {
  const [saved, setSaved] = useState<PublicPreferences>(),
    [patch, setPatch] = useState<PublicPreferences>({})
  const t = searchMessages[language]
  const options = { ...saved, ...patch }
  const load = async () => {
    const result = (await call('search.preferences')) as { saved: PublicPreferences } | undefined
    if (result) {
      setSaved(result.saved)
      setPatch({})
    }
  }
  return (
    <details className="space-y-2">
      <summary>{t.save}</summary>
      <button type="button" onClick={() => void load()}>
        {language === 'en' ? 'Read saved preferences' : '读取现有偏好'}
      </button>
      {saved && (
        <fieldset disabled={blocked} className="grid grid-cols-2 gap-2">
          {preferenceKeys.map(k => {
            const key = k === 'matchPath' ? 'includeFoldersInMatch' : k
            const value = options[key]
            const set = (v: string | number | boolean) => setPatch(old => ({ ...old, [key]: v }))
            return (
              <label key={key} className="flex items-center gap-2">
                {t[k]}
                {k === 'defaultFilter' || k === 'sortBy' ? (
                  <select
                    value={String(value)}
                    onChange={e => set(e.target.value)}
                    className="max-w-full bg-background"
                  >
                    {k === 'defaultFilter'
                      ? SEARCH_FILTERS.map(f => (
                          <option value={f.value} key={f.value}>
                            {getSearchFilterLabel(f.value)}
                          </option>
                        ))
                      : SEARCH_SORT_OPTIONS.map(f => (
                          <option value={f.value} key={f.value}>
                            {getSearchSortLabel(f.value)}
                          </option>
                        ))}
                  </select>
                ) : typeof value === 'number' ? (
                  <input
                    className="w-16 rounded border bg-background"
                    type="number"
                    value={value}
                    onChange={e => set(Number(e.target.value))}
                  />
                ) : (
                  <input type="checkbox" checked={!!value} onChange={e => set(e.target.checked)} />
                )}
              </label>
            )
          })}
          <button
            type="button"
            disabled={!Object.keys(patch).length}
            onClick={() => void call('search.plan', patch)}
          >
            {language === 'en' ? 'Preview changes' : '预览更改'}
          </button>
        </fieldset>
      )}
    </details>
  )
}
