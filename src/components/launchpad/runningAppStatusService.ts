import { invoke } from '@tauri-apps/api/core'
import type { DesktopIcon } from '@/types'

export type RunningAppState = 'background' | 'foreground'

export type RunningAppEntry = Pick<DesktopIcon, 'id' | 'path' | 'target_path'>

export function getRunningAppEntries(icons: DesktopIcon[]): RunningAppEntry[] {
  return icons
    .filter(({ item_type }) => !['folder', 'file', 'website'].includes(item_type))
    .map(({ id, path, target_path }) => ({ id, path, target_path }))
}

/** A null result means the native window is hidden or minimized. */
export function fetchRunningAppStates(apps: RunningAppEntry[]) {
  return invoke<Record<string, RunningAppState> | null>('get_running_app_states', { apps })
}
