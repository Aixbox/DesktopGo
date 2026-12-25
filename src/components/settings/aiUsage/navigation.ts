import { invoke } from '@tauri-apps/api/core'
import { usageSessionRef } from '../../../lib/aiUsage/index'
import type { Navigation, SettingKey, UsageFilter } from '../../ai/contracts'
import { describeSetting, settingKeys } from '../../ai/settings/catalog'
import type { SettingsNavKey } from '../settingsSearchCatalog'

export type SettingsTarget = {
  navKey: SettingsNavKey
  setting: { id: string; fallbackId?: string }
  filter?: UsageFilter
  contextKey?: SettingKey
}

// Native settings windows use the same tab string for cold start and reuse.
// Keep user-controlled identifiers out of the URL and the event stream.
export async function openUsageSettings(sessionId?: string) {
  const tab = sessionId ? `ai-usage:${await usageSessionRef(sessionId)}` : 'ai-usage'
  await openTab(tab)
}

export async function openAssistantSetting(
  target: Extract<Navigation, { page: 'setting' | 'web' }>
) {
  if (!navigationTarget(target)) throw new Error('Unsupported settings destination')
  await openTab(target.page === 'web' ? 'ai-web' : `ai-setting:${target.key}`)
}

async function openTab(tab: string) {
  await invoke('create_settings_window', { returnToMain: false, tab })
  await invoke('activate_settings_window')
}

export function aiTabTarget(tab: string | null): SettingsTarget | null {
  if (tab === 'ai-web' || tab === 'ai-usage') return { navKey: 'ai', setting: { id: tab } }
  if (typeof tab !== 'string') return null
  if (tab.startsWith('ai-setting:')) {
    const key = settingKeys.find(k => tab === `ai-setting:${k}`)
    return key ? navigationTarget({ page: 'setting', key }) : null
  }
  if (!/^ai-usage:us:[0-9a-f]{64}$/.test(tab)) return null
  return { navKey: 'ai', setting: { id: 'ai-usage' }, filter: { sessionRef: tab.slice(9) } }
}

export function navigationTarget(target: Navigation): SettingsTarget | null {
  if (target?.page === 'web') return aiTabTarget('ai-web')
  if (target?.page === 'setting' && settingKeys.includes(target.key)) {
    const { entry } = describeSetting(target.key)
    if (entry.section !== 'launchpad')
      return { navKey: entry.section, setting: { id: entry.id ?? '' }, contextKey: target.key }
  }
  if (target?.page !== 'usage' || !target.filter || Array.isArray(target.filter)) return null
  const filter = target.filter
  if (
    typeof filter !== 'object' ||
    Object.entries(filter).some(
      ([key, value]) =>
        !['sessionRef', 'provider', 'model', 'taskType', 'from', 'to'].includes(key) ||
        typeof value !== 'string' ||
        !value ||
        value.length > 256
    )
  )
    return null
  if (filter.sessionRef && !/^us:[a-f0-9]{64}$/.test(filter.sessionRef)) return null
  return { navKey: 'ai', setting: { id: 'ai-usage' }, filter }
}
