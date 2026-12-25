import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useI18n } from '../../lib/i18n'
import { hiddenIcons } from '../../lib/hiddenIcons'
import { peekSetting } from '../../lib/settingsStore'
import {
  VisibilityChooser,
  HiddenEntryAppearanceButton,
} from '../ai/resources/categories/CategoryControls'
import { createCategoryService } from '../ai/resources/categories/service'
import { readPreferencePolicy } from '../ai/preferences'
import { createPlanCoordinator } from '../ai/plans'
import { ensure, unwrap } from '../ai/plans/journal'
import { approve, scopeAuthority } from '../ai/conversation/approval'
import { callerId } from '../ai/conversation/scope'
import { statusZh, textFor } from '../ai/conversation/messages'
import { visibleVersion } from '../ai/conversation/resourceScope'
import type { Picker } from '../ai/conversation/visibilityEntry'
import type { ChangePlan, OperationContext } from '../ai/contracts'
import { Button } from '../ui/button'

// Use a separate local task and journal namespace. No chat history, model or
// cross-window result ever receives the verified ID, display name or PIN.
function createPrivateTask(picker: Picker) {
  const abort = new AbortController()
  let context: OperationContext | undefined
  const current = () =>
    !abort.signal.aborted && !picker.signal.aborted && hiddenIcons.snapshot().access
      ? context
      : undefined
  const authority = scopeAuthority(current, Date.now() + 600000)
  const service = createCategoryService(authority)
  const plans = createPlanCoordinator({ authority, ...service })
  async function draft(id: string, hide: boolean) {
    ensure(hide ? picker.ids.includes(id) : !picker.ids.length, 'denied')
    ensure((await visibleVersion()) === picker.version, 'conflict')
    const policy = await readPreferencePolicy(),
      layoutMode = await peekSetting('launchpadGridViewMode')
    ensure(layoutMode, 'missing')
    context = {
      taskId: picker.id,
      callerId,
      sessionId: `private:${picker.id}`,
      source: 'settings',
      mode: 'collaborate',
      layoutMode,
      locked: true,
      containerId: null,
      baseline: `${policy.revision}:${picker.version}`,
      authorizationVersion: 1,
      selectedIds: [],
      scope: { operations: ['resources.visibility.edit'], allowedIds: [id], protectedIds: [] },
    }
    ensure(current(), 'denied')
    const diff = unwrap(await service.visibility(id, hide, context))
    ensure(current(), 'denied')
    const plan = unwrap(await plans.create(context, { changes: [diff] }))
    ensure(plan, 'conflict')
    return plan
  }
  async function confirm(plan: ChangePlan) {
    const direction = plan.state === 'applied' ? 'undo' : 'submit'
    const result = await approve({
      plan,
      direction,
      separate: plan.confirmations,
      current,
      resources: service,
      signal: abort.signal,
      verify: async () =>
        !!current() && (direction === 'undo' || (await visibleVersion()) === picker.version),
      port: {
        async read() {
          throw Error('denied')
        },
        async write() {
          throw Error('denied')
        },
      },
    })
    const latest = unwrap(await plans.get(plan))
    if (!result.ok && latest.state === 'preview') throw Error(result.reason)
    return latest
  }
  return { draft, confirm, dispose: () => abort.abort() }
}
export function PersonalVisibility({ picker, close }: { picker: Picker; close: () => void }) {
  const { language } = useI18n(),
    en = language === 'en',
    t = textFor(en)
  const access = useSyncExternalStore(hiddenIcons.subscribe, hiddenIcons.snapshot).access
  const task = useRef<ReturnType<typeof createPrivateTask> | null>(null)
  const [review, set] = useState<{ name: string; plan: ChangePlan }>(),
    [busy, lock] = useState(false),
    [failed, fail] = useState(false)
  useEffect(() => {
    const next = createPrivateTask(picker)
    task.current = next
    return next.dispose
  }, [picker])
  function run(name: string, fn: () => Promise<ChangePlan>) {
    if (!task.current || busy || !access || picker.signal.aborted) return
    lock(true)
    fail(false)
    void fn()
      .then(plan => set({ name, plan }))
      .catch(() => fail(true))
      .finally(() => lock(false))
  }
  const hide = !!picker.ids.length,
    state = review?.plan.state
  return (
    <section className="space-y-3 p-4 text-sm">
      <h3>{t('仅更改可见性，需本人验证')}</h3>
      <VisibilityChooser
        language={language}
        allowedIds={hide ? picker.ids : 'verified-hidden'}
        hide={hide}
        onSelect={(id, action, name) => {
          if (!review) run(name, () => task.current!.draft(id, action))
        }}
      />
      {access && review && state && (
        <div className="rounded-lg border p-3">
          <p>
            L4 · <bdi>{review.name}</bdi> · {review.plan.confirmations[0]?.targetIds.join(', ')} ·{' '}
            {t(hide ? '本人验证并隐藏' : '本人验证并恢复隐藏项')} · {en ? state : statusZh[state]}
          </p>
          {['preview', 'applied'].includes(state) && (
            <Button
              disabled={busy}
              onClick={e => {
                if (e.nativeEvent.isTrusted)
                  run(review.name, () => task.current!.confirm(review.plan))
              }}
            >
              {t(state === 'applied' ? '确认撤销' : '确认应用')}
            </Button>
          )}
        </div>
      )}
      {failed && <p role="alert">{t('请重新选择目标或重新生成方案')}</p>}
      <HiddenEntryAppearanceButton language={language} />
      <Button variant="outline" disabled={busy} onClick={close}>
        {t('清除范围')}
      </Button>
    </section>
  )
}
