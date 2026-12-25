import { useState } from 'react'
import type { AppLanguage } from '@/types'
import { skillMessages } from './messages'
import type { Skill, SkillDraft, SkillRef, SkillStore } from './store'

interface Props {
  readOnly?: boolean
  store: SkillStore
  language: AppLanguage
  /** B2 opens the task/consent view. Resolve a fresh W01 context for skills.preview. */
  onPreview: (ref: SkillRef) => void
}
const button = 'rounded-md border px-2 py-1 hover:bg-accent disabled:opacity-50'
const field = 'w-full rounded-md border bg-background px-2 py-1'
export function SkillManager({ store, language, onPreview,readOnly }: Props) {
  const t = skillMessages[language]
  const blank: SkillDraft = {
    name: '',
    description: '',
    keepDock: true,
    unknownLimit: 0,
    groupBy: language === 'zh' ? '工作' : 'work',
  }
  const [rows, setRows] = useState(() => store.list())
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState(blank)
  const [editing, setEditing] = useState<SkillRef>()
  const [deleting, setDeleting] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<keyof typeof t>()
  function reset(skill?: Skill) {
    setDeleting(undefined)
    setNotice(undefined)
    if (!skill) {
      setEditing(undefined)
      setDraft(blank)
      return
    }
    const { id, revision, ...input } = skill
    setEditing({ id, revision })
    setDraft(input)
  }
  async function change(remove?: SkillRef) {
    if(readOnly)return
    setBusy(true)
    try {
      const result = await (remove ? store.remove(remove) : store.save(draft, editing))
      if (!result.ok) {
        const { reason } = result
        setNotice(
          reason === 'conflict' || reason === 'invalid' || reason === 'budget' ? reason : 'failed'
        )
        return
      }
      if (!remove || editing?.id === remove.id) reset()
      setDeleting(undefined)
      setRows(store.list())
      setQuery('')
      setNotice(remove ? 'deleted' : 'saved')
    } finally {
      setBusy(false)
    }
  }
  const visible = rows.ok
    ? rows.value.filter(s =>
        [
          s.name,
          s.description,
          t[s.groupBy],
          s.keepDock ? t.dock : '',
          s.unknownLimit ? t.limit : '',
        ].some(label => label.toLowerCase().includes(query.trim().toLowerCase()))
      )
    : []
  return (
    <section className="space-y-3 rounded-xl border bg-card p-3 text-sm text-card-foreground">
      <h3 className="font-medium">{t.title}</h3>
      <p className="text-muted-foreground">{t.note}</p>
      <fieldset disabled={busy} className="space-y-2">
        <div className="flex gap-2">
          <input
            type="search"
            className={field}
            aria-label={t.filter}
            placeholder={t.filter}
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={button}
            onClick={() => {
              reset()
              setRows(store.list())
            }}
          >
            {t.reload}
          </button>
        </div>
        {!rows.ok ? (
          <p role="alert">{t.failed}</p>
        ) : !visible.length ? (
          <p>{t.empty}</p>
        ) : (
          <ul className="max-h-60 space-y-2 overflow-auto">
            {visible.map(({ id, revision, ...s }) => (
              <li className="break-words rounded-md border p-2" key={id}>
                <strong>{s.name}</strong>
                <p>{s.description}</p>
                <p>
                  {[
                    s.keepDock && t.dock,
                    s.unknownLimit > 0 && `${t.limit}: ${s.unknownLimit}`,
                    s.groupBy !== 'none' && t[s.groupBy],
                    s.groupBy === 'none' && !s.unknownLimit && t.arrange,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {deleting === id ? (
                    <>
                      <button
                        type="button"
                        className={button}
                        onClick={() => void change({ id, revision })}
                      >
                        {t.confirm}
                      </button>
                      <button
                        type="button"
                        className={button}
                        onClick={() => setDeleting(undefined)}
                      >
                        {t.cancel}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={button}
                        onClick={() => onPreview({ id, revision })}
                      >
                        {t.preview}
                      </button>
                      <button
                        type="button"
                        className={button}
                        disabled={readOnly}
                        onClick={() => reset({ id, revision, ...s })}
                      >
                        {t.edit}
                      </button>
                      <button type="button" disabled={readOnly} className={button} onClick={() => setDeleting(id)}>
                        {t.remove}
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <h4>{editing ? t.edit : t.add}</h4>
        <label className="block">
          {t.name}
          <input
            className={field}
            maxLength={48}
            value={draft.name}
            onChange={e => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label className="block">
          {t.description}
          <input
            className={field}
            maxLength={180}
            value={draft.description}
            onChange={e => setDraft({ ...draft, description: e.target.value })}
          />
        </label>
        <label className="block">
          {t.group}
          <select
            className={field}
            value={draft.groupBy}
            onChange={e => setDraft({ ...draft, groupBy: e.target.value as SkillDraft['groupBy'] })}
          >
            {(['none', '工作', 'work', 'purpose', 'category'] as const).map(key => (
              <option key={key} value={key}>
                {t[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          {t.limit}
          <input
            className={field}
            type="number"
            min={0}
            max={20}
            step={1}
            value={Number.isNaN(draft.unknownLimit) ? '' : draft.unknownLimit}
            onChange={e => setDraft({ ...draft, unknownLimit: e.target.valueAsNumber })}
          />
        </label>
        <label className="block">
          <input
            type="checkbox"
            checked={draft.keepDock}
            onChange={e => setDraft({ ...draft, keepDock: e.target.checked })}
          />{' '}
          {t.dock}
        </label>
        {draft.groupBy === 'none' && !draft.unknownLimit && draft.keepDock && <p>{t.arrange}</p>}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={readOnly||!rows.ok || !draft.name.trim()}
            className={button}
            onClick={() => void change()}
          >
            {t.save}
          </button>
          <button type="button" className={button} onClick={() => reset()}>
            {t.cancel}
          </button>
        </div>
      </fieldset>
      <p role="status">{notice && t[notice]}</p>
    </section>
  )
}
