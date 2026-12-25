import { useState } from 'react'
import { EntryPanel, EntryApproval } from '../resources/entries/EntryPanel'
import { openPersonalPicker } from './visibilityEntry'
import { CategoryDraftForm, CategoryChanges } from '../resources/categories/CategoryControls'
import { IconAuditResults } from '../resources/audit/IconAuditResults'
import type { Conversation } from './controller'
import { textFor } from './messages'
import { unwrap } from '../plans/journal'

export function ResourceControls({
  c,
  en,
  disabled,
}: {
  c: Conversation
  en: boolean
  disabled: boolean
}) {
  const { selection, resources: panel, services, plan } = c.get()
  const { choice } = selection,
    language = en ? 'en' : 'zh',
    t = textFor(en)
  const [offset, page] = useState(0),
    [picked, set] = useState<string[]>([])
  const diff = plan?.diffs[0]
  const details =
    services && plan && diff?.kind === 'action' && diff.capabilityId === 'resources.categories.edit'
      ? services.categories.details(diff.id, plan.context)
      : null
  const visibility = diff?.kind === 'action' && diff.capabilityId === 'resources.visibility.edit'
  const control = panel && choice.kind === 'resources'
  const ids = panel?.items.map(i => i.id) ?? []
  const submit = (id: string, args: object) =>
    void c.safely(async () => {
      if (panel) unwrap(await panel.run({ id, version: 1, args }, new AbortController().signal))
    })
  return (
    <>
      {services && <EntryApproval controller={services.confirmation} locale={language} />}
      {details && <CategoryChanges language={language} patch={details} />}
      {visibility && (
        <p role="alert">
          {t('仅更改可见性，需本人验证')} · {diff.targetIds.join(', ')}
        </p>
      )}
      {choice.kind === 'resources' && (
        <fieldset disabled={disabled || !!plan} className="flex flex-wrap gap-2">
          <label>
            <input
              type="checkbox"
              checked={!!selection.categories}
              onChange={e => c.choose(choice, { categories: e.target.checked })}
            />{' '}
            {t('允许读写全局分类规则（按名称匹配，不移动图标）')}
          </label>
          {!panel && (
            <button type="button" onClick={() => void c.safely(c.localResources)}>
              {t('打开本机管理工具')}
            </button>
          )}
        </fieldset>
      )}
      {control && (
        <>
          <fieldset disabled={disabled || !!plan} className="space-y-2">
            {!!ids.length && (
              <button
                type="button"
                onClick={() => {
                  page(0)
                  set([])
                  submit('resources.icons.audit', {})
                }}
              >
                {t('只读扫描重复和失效入口')}
              </button>
            )}
            {panel.report && (
              <>
                <IconAuditResults
                  report={panel.report}
                  language={language}
                  offset={offset}
                  onPage={page}
                  displayName={id => panel.items.find(i => i.id === id)?.name}
                  selection={{
                    ids: new Set(picked),
                    onChange: (id, on) =>
                      set(old => (on ? [...old, id] : old.filter(i => i !== id))),
                  }}
                />
                <button
                  type="button"
                  disabled={!picked.length}
                  onClick={() => c.choose({ ...choice, selectedIds: picked }, { locked: true })}
                >
                  {t('仅处理勾选项')} ({picked.length})
                </button>
              </>
            )}
            {!selection.suggest && (
              <>
                <EntryPanel
                  manager={panel.services.entries}
                  locale={language}
                  context={panel.context}
                  items={panel.items}
                  run={panel.run}
                />
                {selection.categories &&
                  panel.context.scope.operations.includes('resources.categories.plan') && (
                    <CategoryDraftForm
                      language={language}
                      selectedIds={ids}
                      onDraft={args => submit('resources.categories.plan', args)}
                    />
                  )}
                <button
                  type="button"
                  onClick={() =>
                    void c.safely(() =>
                      openPersonalPicker(
                        ids,
                        panel.version,
                        panel.signal,
                        Number(panel.context.baseline.split(':')[0])
                      )
                    )
                  }
                >
                  {t(ids.length ? '本人验证并隐藏' : '本人验证并恢复隐藏项')}
                </button>
              </>
            )}
          </fieldset>
        </>
      )}
    </>
  )
}
