import { invoke } from '@tauri-apps/api/core'
import { sep } from '@tauri-apps/api/path'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open, type OpenDialogOptions } from '@tauri-apps/plugin-dialog'

type PathPickerOptions = Pick<
  OpenDialogOptions,
  'title' | 'directory' | 'filters' | 'defaultPath'
> & {
  multiple?: false
}

export function openPathPicker(options: PathPickerOptions): Promise<string | null> {
  // Only the Windows main window can be a child of Explorer. Rust checks the
  // actual owner at the time of the request, including during mode changes.
  if (sep() === '\\' && getCurrentWindow().label === 'main') {
    return invoke('pick_main_path', { options })
  }
  return open(options)
}
