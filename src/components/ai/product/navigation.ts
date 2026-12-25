import { invoke } from '@tauri-apps/api/core'
import type { SettingsTarget } from '../../settings/aiUsage/navigation'
const targets = {
  'file-dialog-search': 'settings',
  'launchpad-shortcut': 'settings',
  'search-shortcut': 'settings',
  'auto-start-runtime': 'search',
  'backup-create': 'backup',
  'backup-restore': 'backup',
  'saved-layouts': 'layoutLibrary',
  'app-update': 'update',
  'ai-model-connection': 'ai',
} as const
export function productTarget(tab: string | null): SettingsTarget | null {
  if (!tab || !Object.prototype.hasOwnProperty.call(targets, tab)) return null
  return { navKey: targets[tab as keyof typeof targets], setting: { id: tab } }
}
export async function locate(tab: string) {
  if (!productTarget(tab)) throw Error('invalid')
  await invoke('create_settings_window', { tab, returnToMain: false })
  await invoke('activate_settings_window')
}
