import { invoke } from '@tauri-apps/api/core'
import type { DesktopIcon } from '@/types'

export type RunningAppState = 'background' | 'foreground'

export type RunningAppEntry = Pick<DesktopIcon, 'id' | 'path' | 'target_path'>

export function getRunningAppEntries(icons: DesktopIcon[]): RunningAppEntry[] {
  return icons
    .filter(({ item_type }) => !['folder', 'file', 'website'].includes(item_type))
    .map(({ id, path, target_path }) => ({ id, path, target_path }))
}

export type RunningAppUpdate = {
  revision: string
  states: Record<string, RunningAppState>
  covered: boolean
}

/** Send the catalog once per identity change. A failed call invalidates the
 * token so a recreated/missed native session can recover on the next tick. */
export function createRunningAppReader(apps: RunningAppEntry[]) {
  let revision: string | undefined
  return async (foregroundOnly: boolean) => {
    try {
      const result = await invoke<RunningAppUpdate | null>('get_running_app_states', {
        apps: revision ? undefined : apps,
        revision,
        foregroundOnly,
      })
      if (result) revision = result.revision
      return result
    } catch (error) {
      revision = undefined
      throw error
    }
  }
}
