import { useEffect, useState } from 'react'
import type { AppLanguage } from '../../../../types'
import { hiddenIcons, HIDDEN_ENTRY } from '../../../../lib/hiddenIcons'
import { getSetting } from '../../../../lib/settingsStore'
import type { HiddenEntryAppearance } from '../../../../lib/hiddenEntryAppearance'
import HiddenEntryEditor from '../../../hidden-icons/HiddenEntryEditor'
import { useHiddenAccess } from '../../../hidden-icons/useHiddenAccess'
import { PasswordDialog } from '../../../hidden-icons/PasswordDialog'
import { Button } from '../../../ui/button'
import { categoryMessages } from './messages'
import type { CategoryCommand, Patch } from './rules'
import { Input } from '../../../ui/input'

type Language = { language: AppLanguage }
const operations: CategoryCommand['op'][] = [
  'create',
  'rename',
  'merge',
  'delete',
  'assign',
  'correct',
  'forget',
  'restore',
]

/** Route onDraft through resources.categories.plan, then pass its diff to W02. */
export function CategoryDraftForm({
  language,
  selectedIds,
  onDraft,
}: Language & {
  selectedIds: readonly string[]
  onDraft: (command: CategoryCommand) => void
}) {
  const t = categoryMessages[language]
  const [op, setOp] = useState<CategoryCommand['op']>('assign')
  const [category, setCategory] = useState('')
  const [to, setTo] = useState('')
  const batch = ['assign', 'correct', 'forget', 'restore'].includes(op)
  return (
    <form
      className="space-y-2 text-sm"
      onSubmit={event => {
        event.preventDefault()
        const ids = [...selectedIds]
        switch (op) {
          case 'forget':
            return onDraft({ op, ids })
          case 'create':
          case 'delete':
            return onDraft({ op, category })
          case 'rename':
          case 'merge':
            return onDraft({ op, category, to })
          default:
            return onDraft({ op, category, ids })
        }
      }}
    >
      <p className="text-muted-foreground">{t.rules}</p>
      <select
        className="w-full rounded-md border bg-background p-2"
        aria-label={t.action}
        value={op}
        onChange={e => setOp(e.target.value as CategoryCommand['op'])}
      >
        {operations.map(value => (
          <option key={value} value={value}>
            {t[value]}
          </option>
        ))}
      </select>
      {batch && (
        <p>
          {t.selected}: {selectedIds.length}
        </p>
      )}
      {op !== 'forget' && (
        <Input
          aria-label={t.label}
          placeholder={t.label}
          value={category}
          required
          maxLength={80}
          onChange={e => setCategory(e.target.value)}
        />
      )}
      {(op === 'merge' || op === 'rename') && (
        <Input
          aria-label={t.to}
          placeholder={t.to}
          value={to}
          required
          maxLength={80}
          onChange={e => setTo(e.target.value)}
        />
      )}
      <Button type="submit" disabled={batch && (!selectedIds.length || selectedIds.length > 200)}>
        {t.preview}
      </Button>
    </form>
  )
}

/** Local approval card only. Never include rule names in the model transcript. */
export function CategoryChanges({ patch, language }: Language & { patch: Patch }) {
  const t = categoryMessages[language]
  const describe = (row: Patch['rules'][number]['before'], builtin?: string) =>
    row.deleted
      ? t.deleted
      : (row.entry?.category ?? (builtin ? `${t.builtin} · ${builtin}` : t.none))
  return (
    <section className="space-y-2 text-sm">
      <p className="text-muted-foreground">{t.rules}</p>
      <ul className="max-h-56 overflow-auto break-words">
        {patch.labels.map(l => (
          <li key={l.before ?? l.after}>
            {l.before ?? '—'} → {l.after ?? '—'}
          </li>
        ))}
        {patch.rules.map(r => (
          <li key={r.name}>
            <bdi>{r.name}</bdi> · {describe(r.before, r.builtin)} → {describe(r.after)}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Mount once in a trusted window under ToastProvider. Selection only drafts, never approves. */
export function VisibilityChooser({
  language,
  hide,
  allowedIds,
  onSelect,
}: Language & {
  hide: boolean
  allowedIds: readonly string[] | 'verified-hidden'
  onSelect: (id: string, hide: boolean, name: string) => void
}) {
  const { access, prompt } = useHiddenAccess()
  const t = categoryMessages[language]
  const [result, setResult] = useState<{
    access: string
    hide: boolean
    items: { id: string; name: string }[]
  } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    if (access) {
      void hiddenIcons
        .list(hide ? undefined : access)
        .then(rows => {
          if (active && hiddenIcons.snapshot().access === access) {
            setFailed(false)
            setResult({
              access,
              hide,
              items: rows
                .filter(
                  r =>
                    r.id !== HIDDEN_ENTRY &&
                    !r.hiddenEntry &&
                    r.item_type !== 'special' &&
                    r.hidden === !hide
                )
                .map(({ id, name }) => ({ id, name })),
            })
          }
        })
        .catch(() => {
          if (active) {
            setFailed(true)
            hiddenIcons.lock()
          }
        })
    }
    return () => {
      active = false
    }
  }, [access, hide])
  const items =
    access && result?.access === access && result.hide === hide
      ? result.items.filter(r =>
          allowedIds === 'verified-hidden' ? !hide : allowedIds.includes(r.id)
        )
      : null
  return (
    <section className="space-y-2 text-sm">
      <p>{t.hint}</p>
      <p>{hide ? t.hideEffect : t.restoreEffect}</p>
      {prompt && <PasswordDialog prompt={prompt} />}
      <Button
        size="sm"
        variant="outline"
        onClick={() => (access ? hiddenIcons.lock() : void hiddenIcons.request('open'))}
      >
        {access ? t.lock : t.verify}
      </Button>
      {failed && <p role="alert">{t.failed}</p>}
      {items?.length === 0 && <p>{t.empty}</p>}
      <ul className="max-h-56 overflow-auto">
        {items?.map(({ id, name }) => (
          <li key={id}>
            <Button
              variant="ghost"
              onClick={() => {
                if (hiddenIcons.snapshot().access === access) onSelect(id, hide, name)
              }}
            >
              {t.preview} · {hide ? t.hide : t.unhide} · <bdi>{name}</bdi>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** W04 marks the artwork as personal: open the existing local editor only from a user gesture. */
export function HiddenEntryAppearanceButton({ language }: Language) {
  const [initial, setInitial] = useState<HiddenEntryAppearance>()
  const [failed, setFailed] = useState(false)
  const t = categoryMessages[language]
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setFailed(false)
          void getSetting('hiddenIconsEntryAppearance')
            .then(setInitial)
            .catch(() => setFailed(true))
        }}
      >
        {t.appearance}
      </Button>
      {failed && <p role="alert">{t.failed}</p>}
      {initial && <HiddenEntryEditor initial={initial} onClose={() => setInitial(undefined)} />}
    </>
  )
}
