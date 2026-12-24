import { invoke } from '@tauri-apps/api/core'

export interface Summary {
  version: string
  time: string
  legacy: boolean
  icons: number
  files: number
  bytes: number
  importedFiles: number
  history: number
  external: number
}
export interface Review {
  id: string
  summary: Summary
}
interface SavedBackup {
  path: string
  summary: Summary
}
export interface Notice {
  success: boolean
  safety: string
  error?: string
}
export type Operation = 'create' | 'preview' | 'restore' | 'cancel'
export type Result = { created: SavedBackup } | { review: Review } | { restarting: true } | null
const errors = {
  busy: '请先结束拖动、AI 任务或其他备份操作。',
  invalid: '备份格式无效或版本不受支持。',
  unsafePath: '路径不安全、重复或包含链接。请使用本机普通目录。',
  profile: '备份与当前发行渠道不匹配。1.0.9 ZIP 仅可在正式版恢复。',
  password: '密码不正确，或加密文件已损坏。',
  corrupt: '文件完整性检查失败，请使用其他备份。',
  database: '数据库或布局检查失败，请检查数据后重试。',
  missing: '缺少必要的配置、图标或导入文件，请检查原始数据。',
  managedBackup: '导入项目本身是备份文件，无法重复打包。请先将它移出导入项目。',
  changed: '数据已更改，请重新开始。',
  space: '磁盘空间不足，请释放空间后重试。',
  io: '读写失败，请检查文件权限、占用情况和磁盘空间。',
  limit: '备份超出文件数量或大小限制。',
  flush: '请先结束布局编辑和预览，等待保存完成后重试。',
  recovery: '上次恢复意外中断。',
}
export function backupError(reason: unknown) {
  return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(errors, reason)
    ? errors[reason as keyof typeof errors]
    : errors.io
}
export const backupNotice = () => invoke<Notice | null>('backup_notice')

export async function runBackup(action: Operation, value: string): Promise<Result> {
  if (action === 'restore' || action === 'cancel') {
    await invoke(`backup_${action}`, { id: value })
    return action === 'restore' ? { restarting: true } : null
  }
  if (action === 'create') {
    const created = await invoke<SavedBackup | null>('backup_create', { password: value })
    return created ? { created } : null
  }
  const review = await invoke<Review | null>('backup_preview', { password: value })
  return review ? { review } : null
}
