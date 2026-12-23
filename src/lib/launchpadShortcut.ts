import { invoke } from '@tauri-apps/api/core'

export type ShortcutKey = 'launchpadShortcut' | 'searchShortcut'

export type ShortcutStatus = {
  active: string | null
  unavailable: string[]
}

export type LaunchpadShortcutStatus = ShortcutStatus

export function getLaunchpadShortcutStatus() {
  return invoke<LaunchpadShortcutStatus>('get_launchpad_shortcut_status')
}

export function getShortcutStatus(key: ShortcutKey) {
  return key === 'launchpadShortcut'
    ? getLaunchpadShortcutStatus()
    : invoke<ShortcutStatus>('get_search_shortcut_status')
}

export function updateShortcut(key: ShortcutKey, shortcut: string) {
  const command =
    key === 'launchpadShortcut' ? 'update_launchpad_shortcut' : 'update_search_shortcut'
  return invoke<string>(command, { shortcut })
}

export function setShortcutRecording(recording: boolean) {
  return invoke<void>('set_shortcut_recording', { recording })
}

export function takeLaunchpadShortcutNotice() {
  return invoke<LaunchpadShortcutStatus | null>('take_launchpad_shortcut_notice')
}

export async function openShortcutSettings() {
  await invoke('create_settings_window', { returnToMain: true, tab: 'launchpad-shortcut' })
  await invoke('activate_settings_window')
}
