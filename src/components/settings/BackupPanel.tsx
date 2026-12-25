import { ArchiveRestore, FileArchive, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingCard, SettingGroup } from '@/components/ui/setting-components'
import { useI18n } from '@/lib/i18n'
import { backupError, type Summary } from './backupService'
import { SettingsGuide } from '../ai/product/backup/SettingsGuide'
import { useBackup } from './useBackup'

const progress = {
  create: '请选择保存位置，正在打包并校验数据…',
  preview: '请选择备份，正在检查文件和布局…',
  restore: '正在为当前数据创建安全副本，随后将重启…',
  cancel: '正在清理临时文件…',
}
function Details({ summary: s }: { summary: Summary }) {
  const { t, locale } = useI18n()
  return (
    <div className="space-y-1 text-sm leading-6">
      <p>
        DesktopGo {s.version} · {new Date(s.time).toLocaleString(locale)}
      </p>
      <p>
        {t('{icons} 个图标 · {history} 条布局历史 · {imports} 个导入文件', {
          icons: s.icons,
          history: s.history,
          imports: s.importedFiles,
        })}
      </p>
      <p>
        {t('共 {files} 个文件，{size} MB', {
          files: s.files,
          size: (s.bytes / 1048576).toFixed(2),
        })}
      </p>
      {s.external > 0 && (
        <p className="text-muted-foreground">
          {t('{count} 个图标含外部引用。原文件不在备份中，换机后可能需要重新指定。', {
            count: s.external,
          })}
        </p>
      )}
    </div>
  )
}

export function BackupPanel() {
  const { t } = useI18n()
  const flow = useBackup()
  const { open, notice, result, error } = flow
  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-base font-semibold">{t('备份与恢复')}</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          {t(
            '升级前保存当前档案的设置、两种网格布局和历史、图标库、壁纸、搜索记录、AI 密钥与对话、知识库及托管文件。'
          )}
        </p>
      </div>
      {notice && (
        <div role="status" className="space-y-1 break-all rounded-card border p-4 text-sm">
          <strong>{notice.success ? t('数据已恢复。') : t('恢复未完成，已保留原数据。')}</strong>
          {notice.error && <p>{t(backupError(notice.error))}</p>}
          <p>{t('恢复前的安全副本：{path}', { path: notice.safety })}</p>
        </div>
      )}
      {result && 'created' in result && (
        <div role="status" className="rounded-card border border-primary/50 p-4">
          <h3 className="mb-2 font-medium">{t('完整备份已保存并通过校验。')}</h3>
          <p className="mb-2 select-text break-all text-sm">
            {t('保存位置：{path}', { path: result.created.path })}
          </p>
          <Details summary={result.created.summary} />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      )}
      <SettingGroup>
        <SettingCard
          settingId="backup-create"
          label={t('创建完整备份')}
          desc={t(
            '保存为普通 ZIP，包含已配置的 AI 密钥，请妥善保管。默认导入目录包含子文件夹，自定义目录只收录可识别的托管项目，外部文件仅保存引用。'
          )}
        >
          <Button onClick={() => open('create')}>
            <FileArchive />
            {t('创建完整备份')}
          </Button>
        </SettingCard>
        <SettingCard
          settingId="backup-restore"
          label={t('从备份恢复')}
          desc={t('选择当前发行渠道的备份 ZIP，核对摘要后再恢复。正式版也支持 1.0.9 手工备份。')}
        >
          <Button variant="outline" onClick={() => open('preview')}>
            <ArchiveRestore />
            {t('从备份恢复')}
          </Button>
        </SettingCard>
      </SettingGroup>
      <SettingsGuide />
      <BackupDialog flow={flow} />
    </section>
  )
}

function BackupDialog({ flow }: { flow: ReturnType<typeof useBackup> }) {
  const { t } = useI18n()
  const { dialog, busy, result, review, confirmRestore, cancel } = flow
  const restarting = !!result && 'restarting' in result
  return (
    <dialog
      ref={dialog}
      aria-labelledby="backup-title"
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => {
        event.preventDefault()
        if (!restarting) cancel()
      }}
      className="window-portal-overlay bg-black/35 text-foreground open:flex"
    >
      <div className="m-auto max-h-[92vh] w-[min(30rem,92vw)] space-y-4 overflow-y-auto rounded-card border border-border bg-card p-5 text-sm leading-6 shadow-lg">
        <h3 className="text-base font-semibold" id="backup-title">
          {t(busy === 'create' ? '创建完整备份' : '从备份恢复')}
        </h3>
        {busy || restarting ? (
          <p role="status" className="flex items-center gap-2">
            <LoaderCircle className="size-4 shrink-0 animate-spin" />
            {t(busy ? progress[busy] : '恢复已安排，正在重启 DesktopGo…')}
          </p>
        ) : review ? (
          <>
            <Details summary={review.summary} />
            <p>
              {t(
                '请只恢复可信的备份。确认后将先保存当前数据的 ZIP 副本，再重启并覆盖本档案的设置、布局、图标库和 AI 等数据。'
              )}
            </p>
            <p>
              {t(
                '导入文件将放入本机 Imported Files 下的新目录，不覆盖已有文件。后续导入使用默认目录。'
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={cancel}>
                {t('取消')}
              </Button>
              <Button variant="destructive" onClick={confirmRestore}>
                {t('确认恢复并重启')}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  )
}
