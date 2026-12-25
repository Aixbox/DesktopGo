import { useEffect, useState } from 'react'
import { peekSetting } from '../../../../lib/settingsStore'
import { useI18n } from '../../../../lib/i18n/context'
import { refuse, success } from '../../contracts/index'
import { createBackupFlow, type BackupStatus } from './flow'
import { BackupGuide } from './BackupGuide'
import { personalBackup } from './gate'
import { locate } from '../navigation'

export function SettingsGuide() {
  const [status, setStatus] = useState<BackupStatus>()
  const { language } = useI18n()
  useEffect(() => {
    let active = true
    const flow = createBackupFlow({
      now: Date.now,
      current: () => refuse('denied'),
      consume: () => refuse('denied'),
    })
    void flow
      .status()
      .then(next => {
        if (active) setStatus(next)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  if (!status) return null
  return (
    <BackupGuide
      status={status}
      onNavigate={entry => void locate(entry.id)}
      onVerify={async (action, signal) => {
        const create = action === 'create',
          en = language === 'en'
        const text = create
          ? en
            ? 'Save and verify a full ZIP including credentials, settings and private data?'
            : '保存并校验完整 ZIP？包含凭据、设置和私人数据。'
          : en
            ? 'Choose a ZIP for verification only? No data will be replaced.'
            : '选择 ZIP 仅作校验？不会覆盖数据。'
        if ((await window.confirm(`L3 · ${text}`)) !== true || signal.aborted)
          return refuse('cancelled')
        const layoutMode = await peekSetting('launchpadGridViewMode')
        if (!layoutMode) return refuse('unavailable')
        const id = crypto.randomUUID()
        const next = await personalBackup(
          action,
          {
            taskId: id,
            callerId: 'desktopgo.settings.v1',
            sessionId: id,
            source: 'settings',
            mode: 'collaborate',
            locked: true,
            layoutMode,
            scope: { allowedIds: [], operations: [], protectedIds: [] },
            containerId: null,
            selectedIds: [],
            baseline: id,
            authorizationVersion: 1,
          },
          { planId: id, revision: 1 },
          signal
        )
        if (signal.aborted) return refuse('cancelled')
        setStatus(next)
        return success(null)
      }}
    />
  )
}
