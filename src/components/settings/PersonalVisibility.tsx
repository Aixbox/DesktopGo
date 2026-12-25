import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useI18n } from '../../lib/i18n'
import { hiddenIcons } from '../../lib/hiddenIcons'
import {
  VisibilityChooser,
  HiddenEntryAppearanceButton,
} from '../ai/resources/categories/CategoryControls'
import { statusZh, textFor } from '../ai/conversation/messages'
import type { Picker } from '../ai/conversation/visibilityEntry'
import type { ChangePlan } from '../ai/contracts'
import { Button } from '../ui/button'
import { createPrivateTask } from './personalVisibilityTask'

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
          if (!review) run(name, () => task.current!.draft(id, action, name))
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
