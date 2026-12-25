import { useEffect, useReducer, useState } from 'react'
import type { ClassificationDecision, ExecutionRequest } from '../contracts'
import { decide, type Category } from './evidence'
import type { WebTask } from './task'

const webText = {
  zh: {
    notice:
      '检索可能收费，服务商可能生成摘要。停止仅阻止后续检索，无法收回已发送的关键词。关闭检索不代表云端对话离线。',
    allow: '仅允许所选查询',
    skip: '跳过',
    stop: '停止检索',
    next: '查看下一批',
    remaining: '本批未查',
    user: '用户指定',
    local: '本地知识库',
    cache: '缓存',
    web: '联网查证',
    uncertain: '待确认',
    pending: '待查',
    running: '检索中',
    sent: '已查',
    skipped: '跳过',
    failed: '失败',
    stay: '留在原位',
    accept: '采纳到草稿',
    all: '采纳明确建议到草稿',
    remember: '记住此分类',
    choose: '选择分类',
  },
  en: {
    notice:
      'Search may cost money and the provider may generate summaries. Stopping cannot recall keywords already sent. Disabling search does not make cloud chat offline.',
    allow: 'Allow selected once',
    skip: 'Skip',
    stop: 'Stop search',
    next: 'Review next batch',
    remaining: 'Outside this batch',
    user: 'User choice',
    local: 'Local catalog',
    cache: 'Cached',
    web: 'Web evidence',
    uncertain: 'Needs review',
    pending: 'Pending',
    running: 'Searching',
    sent: 'Searched',
    skipped: 'Skipped',
    failed: 'Failed',
    stay: 'Keep in place',
    accept: 'Accept in draft',
    all: 'Accept clear suggestions in draft',
    remember: 'Remember category',
    choose: 'Choose category',
  },
}
interface Props {
  task: WebTask
  request: ExecutionRequest
  categories: readonly Category[]
  english: boolean
  onDraft: (decisions: readonly ClassificationDecision[]) => void
  onOpenSource: (url: string) => void
  onRemember: (name: string, category: Category) => void
}
/** Optional trusted view for W08. Mount with key=taskId. Parent owns draft revision and source opening. */
export function WebEvidence({
  task,
  request,
  categories,
  english,
  onDraft,
  onOpenSource,
  onRemember,
}: Props) {
  const [, render] = useReducer(n => n + 1, 0)
  const [excluded, setExcluded] = useState<string[]>([])
  const [choices, setChoices] = useState<Record<string, string>>({})
  useEffect(() => task.subscribe(render), [task])
  const text = english ? webText.en : webText.zh
  const consent = task.consent(),
    progress = task.progress(),
    cards = task.evidence()
  const selected = consent.queries.map(q => q.queryId).filter(id => !excluded.includes(id))
  const pending = progress.some(
    p => p.state === 'pending' && consent.queries.some(q => q.queryId === p.queryId)
  )
  const busy = progress.some(p => p.state === 'running')
  const suggestions = cards.flatMap(e =>
    e.objectIds.map(objectId => {
      const category = categories.find(c => c.id === (choices[objectId] ?? e.categoryId))
      const decision: ClassificationDecision = {
        objectId,
        action: e.categoryId === category?.id ? 'accept' : 'override',
        categoryId: category?.id ?? null,
        destinationId: category?.destinationId ?? null,
      }
      return { e, category, decision }
    })
  )
  const apply = (decisions: ClassificationDecision[]) =>
    onDraft(decide(cards, categories, decisions))
  const batch = suggestions.filter(s => s.category).map(s => s.decision)
  return (
    <section className="space-y-3 rounded-lg border border-border p-3 text-sm">
      {!!consent.queries.length && (
        <fieldset className="space-y-2">
          <legend className="font-medium">{consent.provider}</legend>
          <p className="text-xs text-muted-foreground">{text.notice}</p>
          {consent.queries.map(q => (
            <label key={q.queryId} className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={busy || !pending}
                checked={!excluded.includes(q.queryId)}
                onChange={e =>
                  setExcluded(
                    e.target.checked
                      ? excluded.filter(id => id !== q.queryId)
                      : [...excluded, q.queryId]
                  )
                }
              />
              {q.keywords}
            </label>
          ))}
          <div className="flex flex-wrap gap-3">
            {pending && !busy && (
              <>
                <button
                  type="button"
                  disabled={!selected.length}
                  onClick={() => {
                    if (task.approve(selected).ok) void task.run(request)
                  }}
                >
                  {text.allow}
                </button>
                <button type="button" onClick={() => task.approve([])}>
                  {text.skip}
                </button>
              </>
            )}
            {(pending || busy) && (
              <button type="button" onClick={task.stop}>
                {text.stop}
              </button>
            )}
          </div>
        </fieldset>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {(['pending', 'running', 'sent', 'cache', 'skipped', 'failed'] as const)
          .map(state => `${text[state]} ${progress.filter(p => p.state === state).length}`)
          .join(' · ')}
      </p>
      {!!task.remaining().length && (
        <p>
          {text.remaining}: {task.remaining().join(', ')}{' '}
          <button type="button" disabled={pending || busy} onClick={task.nextBatch}>
            {text.next}
          </button>
        </p>
      )}
      {batch.length > 1 && (
        <button type="button" onClick={() => apply(batch)}>
          {text.all}
        </button>
      )}
      {suggestions.map(({ e, category, decision }) => (
        <article key={decision.objectId} className="space-y-2 border-t border-border pt-2">
          <p>
            {e.product} · {text[e.origin]} · {e.reason}
          </p>
          <p className="text-xs text-muted-foreground">
            {e.queriedAt !== null && new Date(e.queriedAt).toLocaleString()}{' '}
            {category?.destinationId}
          </p>
          {e.sources.map(s => (
            <button
              key={s.url}
              className="block break-all text-left underline"
              type="button"
              onClick={() => onOpenSource(s.url)}
            >
              {s.title} · {s.url}
            </button>
          ))}
          <div className="flex flex-wrap gap-2">
            <select
              aria-label={`${e.product} ${text.choose}`}
              className="rounded border border-border bg-background"
              value={category?.id ?? ''}
              onChange={event =>
                setChoices({ ...choices, [decision.objectId]: event.target.value })
              }
            >
              <option value="">{text.choose}</option>
              {categories.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button type="button" disabled={!category} onClick={() => apply([decision])}>
              {text.accept}
            </button>
            <button type="button" onClick={() => apply([{ ...decision, action: 'stay' }])}>
              {text.stay}
            </button>
            <button type="button" onClick={() => apply([{ ...decision, action: 'skip' }])}>
              {text.skip}
            </button>
            <button
              type="button"
              disabled={!category}
              onClick={() => category && onRemember(e.product, category)}
            >
              {text.remember}
            </button>
          </div>
        </article>
      ))}
    </section>
  )
}
