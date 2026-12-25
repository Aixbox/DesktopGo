import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../../ui/button'
import { useI18n } from '../../../../lib/i18n/context'
import type { Result } from '../../contracts/index'
import { backupEntries, type BackupAction, type BackupEntry, type BackupStatus } from './flow'
import { backupFlowMessages } from './messages'

interface Props {
  status: BackupStatus
  onNavigate(entry: BackupEntry): void
  /** Local user gesture only. Host issues the separate approval and refreshes status. */
  onVerify?: (action: BackupAction, signal: AbortSignal) => Promise<Result<unknown>>
}

export function BackupGuide({ status, onNavigate, onVerify }: Props) {
  const { language } = useI18n()
  type Message = keyof typeof backupFlowMessages
  const t = (key: Message) => (language === 'zh' ? key : backupFlowMessages[key])
  const active = useRef<AbortController | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [notice, setNotice] = useState<Message>()
  useLayoutEffect(
    () => () => {
      active.current?.abort()
      active.current = null
    },
    []
  )
  async function start(action: BackupAction) {
    if (!onVerify || active.current || status.unavailableReason) return
    const controller = new AbortController()
    active.current = controller
    setWaiting(true)
    setNotice(undefined)
    try {
      const result = await onVerify(action, controller.signal)
      if (active.current !== controller) return
      setNotice(
        result.ok
          ? '已校验'
          : result.reason === 'cancelled'
            ? '已取消，未放行方案。'
            : result.reason === 'timeout'
              ? '等待超时，未放行方案。请先核对原生操作结果。'
              : '校验未完成，未放行方案。请检查授权、文件版本和磁盘空间。'
      )
    } catch {
      if (active.current === controller)
        setNotice('校验未完成，未放行方案。请检查授权、文件版本和磁盘空间。')
    } finally {
      if (active.current === controller) {
        active.current = null
        setWaiting(false)
      }
    }
  }
  const last = status.lastVerified
  const counts = (row: BackupStatus['paged']) =>
    row ? `${t('自动')} ${row.auto} · ${t('已保存')} ${row.saved}` : t('未知')
  return (
    <section aria-label={t('备份与恢复')} className="space-y-3 rounded-xl border p-4 text-sm">
      <h3 className="font-semibold">{t('备份与恢复')}</h3>
      <p>{t('布局快照只保留图标排列，不包含设置、凭据或原文件。')}</p>
      <p>
        {t('分页')} · {counts(status.paged)}
        <br />
        {t('滚动')} · {counts(status.scroll)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={waiting}
        onClick={() => onNavigate(backupEntries.layout)}
      >
        {t('打开布局库')}
      </Button>
      <p>
        {t(
          '普通 ZIP 包含设置、两种布局和历史、图标库、壁纸、搜索记录、AI 密钥与对话、知识库和托管文件。请妥善保管。外部文件仅保留引用。'
        )}
      </p>
      <p>
        {t(
          '只校验不会恢复。覆盖当前档案并重启须本人在设置中重新选取可信 ZIP、核对摘要并确认。恢复前会创建安全副本。'
        )}
      </p>
      {last ? (
        <p>
          {t(last.action === 'create' ? '上次创建并校验' : '上次选取并校验')} ·{' '}
          {new Date(last.at).toLocaleString(language)} {last.scope.legacy && t('旧版备份')}
          <br />
          {t('图标')} {last.scope.icons} · {t('布局历史')} {last.scope.history} · {t('导入文件')}{' '}
          {last.scope.importedFiles} · {t('外部引用')} {last.scope.external}
        </p>
      ) : (
        <p>{t('本次会话尚无校验记录，无法判断磁盘上的 ZIP 是否可用。')}</p>
      )}
      {status.restore === 'success' && <p>{t('最近恢复成功')}</p>}
      {status.restore === 'failed' && <p>{t('最近恢复未完成，请在设置中查看')}</p>}
      <p className="text-muted-foreground">
        {t('请先结束 AI 任务、拖动和布局预览，在设置窗口操作。')}
      </p>
      <p role="status">
        {waiting
          ? t('正在校验或等待文件选择…')
          : notice
            ? t(notice)
            : status.unavailableReason === 'busy' && t('等待原生操作结束，请勿重复提交。')}
      </p>
      <div className="flex flex-wrap gap-2">
        {waiting ? (
          <Button type="button" size="sm" onClick={() => active.current?.abort()}>
            {t('停止等待')}
          </Button>
        ) : (
          <>
            {onVerify && !status.unavailableReason ? (
              <>
                <Button type="button" size="sm" onClick={() => void start('create')}>
                  {t('创建并校验完整备份')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void start('preview')}
                >
                  {t('选择 ZIP 仅校验')}
                </Button>
              </>
            ) : (
              <Button type="button" size="sm" onClick={() => onNavigate(backupEntries.create)}>
                {t('打开备份设置')}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigate(backupEntries.preview)}
            >
              {t('前往设置本人恢复')}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
