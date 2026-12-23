import { invoke } from '@tauri-apps/api/core'
import { translate } from './i18n'
import { openPathPicker } from './pathPicker'

export async function chooseImportedFilesDirectory(): Promise<string | null> {
  return openPathPicker({ directory: true, title: translate('选择导入文件夹') })
}

export async function pickImportedFilesDirectory(): Promise<string | null> {
  const path = await chooseImportedFilesDirectory()
  if (path === null) return null
  return invoke<string>('set_imported_files_directory', { path })
}
