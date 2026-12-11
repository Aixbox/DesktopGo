import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { translate } from './i18n'

export async function pickImportedFilesDirectory(): Promise<string | null> {
  const path = await open({ directory: true, title: translate('选择导入文件夹') })
  if (typeof path !== 'string') return null
  return invoke<string>('set_imported_files_directory', { path })
}
