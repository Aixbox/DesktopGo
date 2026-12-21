import { invoke } from '@tauri-apps/api/core'

export type LaunchpadShortcutStatus = {
  active: string | null
  unavailable: string[]
}

export function getLaunchpadShortcutStatus() {
  return invoke<LaunchpadShortcutStatus>('get_launchpad_shortcut_status')
}

export function takeLaunchpadShortcutNotice() {
  return invoke<LaunchpadShortcutStatus | null>('take_launchpad_shortcut_notice')
}

export async function openShortcutSettings() {
  await invoke('create_settings_window', { returnToMain: true, tab: 'launchpad-shortcut' })
  await invoke('activate_settings_window')
}
