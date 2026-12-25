import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { listLayoutVersions } from '../../../layout-library/layoutLibrary'
import { backupNotice, runBackup, type Summary } from '../../../settings/backupService'

/** No restore operation, path, archive, preview ticket or notice text leaves this adapter. */
export interface BackupPort {
  inSettings(): boolean
  layouts(mode: 'paged' | 'scroll'): Promise<readonly { kind: string }[]>
  restoreStatus(): Promise<'success' | 'failed' | 'no-notice'>
  verify(action: 'create' | 'preview'): Promise<VerifiedScope | null>
}

function scope(summary: Summary) {
  const { icons, history, importedFiles, external, legacy } = summary
  if (
    typeof legacy !== 'boolean' ||
    ![icons, history, importedFiles, external].every(n => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error('invalid')
  return { icons, history, importedFiles, external, legacy }
}
export type VerifiedScope = ReturnType<typeof scope>

export function nativeBackupPort(run = runBackup): BackupPort {
  return {
    inSettings() {
      try {
        return getCurrentWindow().label === 'settings'
      } catch {
        return false
      }
    },
    // The current layout-library UI only types paged; the same Rust command supports both.
    layouts: mode =>
      mode === 'paged' ? listLayoutVersions(mode) : invoke('list_layout_versions', { scope: mode }),
    async restoreStatus() {
      const notice = await backupNotice()
      return !notice ? 'no-notice' : notice.success ? 'success' : 'failed'
    },
    async verify(action) {
      if (action !== 'create' && action !== 'preview') throw new Error('invalid')
      const result = await run(action)
      if (!result) return null
      if ('review' in result) {
        try {
          if (action !== 'preview') throw new Error('invalid')
          return scope(result.review.summary)
        } finally {
          // Always discard the staging area, even after UI cancellation or timeout.
          await run('cancel', result.review.id)
        }
      }
      // archive::create inspects the staged DB and reads back the ZIP before persisting it.
      if (
        action !== 'create' ||
        !('created' in result) ||
        !result.created.path ||
        result.created.summary.legacy
      )
        throw new Error('invalid')
      return scope(result.created.summary)
    },
  }
}
