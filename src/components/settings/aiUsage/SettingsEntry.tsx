import { useState } from 'react'
import { categories, describeSetting, settingKeys, type Category } from '../../ai/settings/catalog'
import { useOpenAiWindow } from '../../ai/useOpenAiWindow'
import { useToast } from '../../ui/toast'
import { openSettingsEntry } from './context'
import { action, control, settingsText } from './messages'

const items = settingKeys.map(key => ({ ...describeSetting(key), key }))
const groups = (Object.keys(categories) as Category[]).filter(category => category !== 'internal')

export function SettingsEntry({
  current,
  contextKey,
  english,
}: {
  current?: string
  contextKey?: string
  english: boolean
}) {
  const t = settingsText(english)
  const open = useOpenAiWindow()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [value, setValue] = useState('')
  // Some cards represent multiple fields. Ask for an explicit choice rather than guessing.
  const matches = items.filter(item => current && item.entry.id === current)
  const selected = value || contextKey || (matches.length === 1 ? matches[0].key : '')
  const ask = async () => {
    const item = items.find(i => i.key === selected)
    const category = groups.find(group => group === selected)
    if (!item && !category) return
    setBusy(true)
    try {
      const ok = await openSettingsEntry(
        item
          ? { source: 'settings', kind: 'item', key: item.key }
          : { source: 'settings', kind: 'category', category: category! },
        open
      )
      if (!ok) toast.error(t('助手未接收设置范围，请重试。'))
    } catch {
      toast.error(t('助手未接收设置范围，请重试。'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 mb-3">
      <select
        aria-label={t('设置分类或设置项')}
        className={control}
        value={selected}
        onChange={e => setValue(e.target.value)}
      >
        <option value="" disabled>
          {t('设置分类或设置项')}
        </option>
        {groups.map(group => {
          const label = categories[group][english ? 1 : 0]
          return (
            <optgroup key={group} label={label}>
              <option value={group}>
                {label} · {t('本类全部设置')}
              </option>
              {items
                .filter(i => i.category === group)
                .map(i => (
                  <option key={i.key} value={i.key}>
                    {english ? i.englishName : i.name}
                  </option>
                ))}
            </optgroup>
          )
        })}
      </select>
      <button type="button" className={action} disabled={busy || !selected} onClick={ask}>
        {t('向 AI 助手提问')}
      </button>
    </div>
  )
}
