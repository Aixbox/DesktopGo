import { useState } from 'react'
import type { Answer, ChangePlan, Clarification, PlanDiff } from '../contracts'
import { consumerTiming } from '../effects/labels'
import { describeSetting } from '../settings'
import { descriptions } from '../groups'
import { requiresSeparate, selected } from './approval'
import type { Conversation } from './controller'
import { statusZh, textFor } from './messages'

export function QuestionCard({
  question: q,
  english,
  answer,
}: {
  question: Clarification
  english: boolean
  answer: (a: Answer) => void
}) {
  const [ids, setIds] = useState<string[]>([]),
    [text, setText] = useState('')
  const t = textFor(english),
    ref = { taskId: q.taskId, questionId: q.questionId }
  return (
    <form
      className="space-y-2 rounded-lg border border-border p-3"
      onSubmit={e => {
        e.preventDefault()
        if (text.trim()) answer({ ...ref, kind: 'text', text: text.trim() })
        else if (ids.length) answer({ ...ref, kind: 'select', optionIds: ids })
      }}
    >
      <fieldset>
        <legend className="font-medium">{q.prompt}</legend>
        {q.options.map(o => (
          <label key={o.id} className="block">
            <input
              type={q.multiple ? 'checkbox' : 'radio'}
              name={q.questionId}
              checked={ids.includes(o.id)}
              onChange={e => {
                setText('')
                setIds(
                  !q.multiple
                    ? [o.id]
                    : e.target.checked
                      ? [...ids, o.id]
                      : ids.filter(id => id !== o.id)
                )
              }}
            />{' '}
            {o.label}
          </label>
        ))}
        {q.allowText && (
          <input
            className="w-full rounded border border-border bg-background p-1"
            aria-label={t('自填')}
            placeholder={t('自填')}
            maxLength={300}
            value={text}
            onChange={e => {
              setIds([])
              setText(e.target.value)
            }}
          />
        )}
      </fieldset>
      <p>{t('回答不授予查询或写入权限')}</p>
      <button type="submit" disabled={!text.trim() && !ids.length}>
        {t('提交回答')}
      </button>
      {q.allowSkip && (
        <button type="button" onClick={() => answer({ ...ref, kind: 'skip' })}>
          {t('跳过')}
        </button>
      )}
    </form>
  )
}
function label(d: PlanDiff, en: boolean) {
  if (d.kind === 'setting') {
    const info = describeSetting(d.key)
    return en ? info.englishName : info.name
  }
  return (
    descriptions[d.capabilityId as keyof typeof descriptions]?.split(' / ')[en ? 1 : 0] ??
    d.capabilityId
  )
}
export function PlanCard({
  controller: c,
  plan: p,
  english: en,
  disabled,
}: {
  controller: Conversation
  plan: ChangePlan
  english: boolean
  disabled: boolean
}) {
  const [approved, setApproved] = useState<string[]>([])
  const { review, shown, manual } = c.get(),
    t = textFor(en),
    status = (name: string) => (en ? name : (statusZh[name] ?? name))
  const preview = p.state === 'preview',
    work = c.safely
  const separate = selected(p).filter(requiresSeparate)
  const ready = separate.every(d => approved.includes(d.id)) && p.selectedDiffIds.length > 0
  const differences = p.diffs.map(d => {
    const checked = p.selectedDiffIds.includes(d.id),
      outcome = p.outcomes.find(o => o.diffId === d.id)
    return (
      <li key={d.id} className="space-y-1 border-t border-border py-2 break-words">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={checked}
            disabled={
              disabled ||
              !preview ||
              (d.kind === 'action' &&
                /^(entry\.|resources\.|library\.|widget\.)/.test(d.capabilityId)) ||
              !!review ||
              d.dependsOn.some(id => !p.selectedDiffIds.includes(id))
            }
            onChange={() => void work(() => c.toggle(d.id))}
          />
          <strong>{label(d, en)}</strong>
          <span>
            {d.risk} · {status(d.preview)} · {status(d.recovery)}
          </span>
        </label>
        <p className="select-text break-all">
          {d.kind === 'setting'
            ? `${JSON.stringify(d.saved)} (${JSON.stringify(d.effective)}) → ${JSON.stringify(d.target)}`
            : `${d.before} → ${d.after} · ${d.targetIds.length}`}
        </p>
        {d.kind === 'setting' && Object.prototype.hasOwnProperty.call(consumerTiming, d.key) && (
          <p>{consumerTiming[d.key as keyof typeof consumerTiming][en ? 'en' : 'zh']}</p>
        )}
        {d.dependsOn.length > 0 && (
          <p>
            {t('依赖')}:{' '}
            {d.dependsOn
              .map(id => p.diffs.find(item => item.id === id))
              .map(item => item && label(item, en))
              .join(' · ')}
          </p>
        )}
        {outcome && (
          <p role="status">
            {status(outcome.state)} {outcome.reason && status(outcome.reason)}
          </p>
        )}
        {review && checked && requiresSeparate(d) && (
          <label className="block font-medium text-amber-700 dark:text-amber-300">
            <input
              type="checkbox"
              disabled={disabled}
              checked={approved.includes(d.id)}
              onChange={e =>
                setApproved(
                  e.target.checked ? [...approved, d.id] : approved.filter(id => id !== d.id)
                )
              }
            />{' '}
            {t('单独确认此系统行为')} · {label(d, en)} →{' '}
            {JSON.stringify(
              d.kind === 'setting' ? (review === 'undo' ? d.saved : d.target) : d.after
            )}
          </label>
        )}
      </li>
    )
  })
  return (
    <section
      aria-label={t('方案')}
      className="space-y-2 rounded-xl border border-border bg-background/80 p-3"
    >
      <header className="font-medium">
        {t('方案')} v{p.revision} · {status(p.state)} · {p.selectedDiffIds.length}/{p.diffs.length}{' '}
        {manual && `· ${t('手动调整')} v${manual}`}
      </header>
      {!p.diffs.some(
        d => d.kind === 'action' && /^(entry\.|library\.|resources\.)/.test(d.capabilityId)
      ) && <p>{t('保留 Dock 与固定文件夹')}</p>}
      {p.diffs.some(d => d.kind === 'setting' && d.key === 'launchpadGridViewMode') && (
        <p>{t('取消模式将同时取消相关分组和移动')}</p>
      )}
      {p.diffs.some(d => d.kind === 'action' && d.capabilityId.startsWith('library.')) && (
        <p>
          {t('仅限本次布局版本，应用将替换当前布局')} · {p.context.layoutMode} ·{' '}
          {p.context.selectedIds.join(', ')}
        </p>
      )}
      <ul>{differences}</ul>
      {['partial', 'applying'].includes(p.state) && (
        <p role="alert">{t('需人工核对，禁止重试写入')}</p>
      )}
      <fieldset disabled={disabled} className="flex flex-wrap gap-2">
        {review ? (
          <>
            <button
              type="button"
              disabled={!ready}
              onClick={event => {
                if (separate.length && !event.nativeEvent.isTrusted) return
                void work(() =>
                  c.confirm(
                    p,
                    p.confirmations.filter(scope => approved.includes(scope.diffIds[0]))
                  )
                )
              }}
            >
              {t(review === 'submit' ? '确认应用' : '确认撤销')} v{p.revision}
            </button>
            <button
              type="button"
              onClick={() => {
                c.update({ review: undefined })
                if (preview) void work(c.show)
              }}
            >
              {t('取消确认')}
            </button>
          </>
        ) : preview ? (
          <>
            {!shown && selected(p).some(d => d.preview === 'live') && (
              <button type="button" onClick={() => void work(c.show)}>
                {t('预览')}
              </button>
            )}
            <button
              type="button"
              disabled={!p.selectedDiffIds.length}
              onClick={() => void work(() => c.review('submit'))}
            >
              {t('核对并应用')}
            </button>
            <button type="button" onClick={() => void work(c.dismiss)}>
              {t(
                p.diffs.some(
                  d =>
                    d.kind === 'action' && /^(entry\.|resources\.|library\.)/.test(d.capabilityId)
                )
                  ? '放弃本次资源草稿'
                  : '退出预览并保留草稿'
              )}
            </button>
          </>
        ) : p.state === 'applied' && p.undoRef ? (
          <button type="button" onClick={() => void work(() => c.review('undo'))}>
            {t('撤销')}
          </button>
        ) : null}
      </fieldset>
    </section>
  )
}
