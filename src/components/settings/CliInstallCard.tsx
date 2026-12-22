import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, Copy, Terminal } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { Button } from '../ui/button'
import { SettingCard } from '../ui/setting-components'
import { useCopyText } from '../ui/useCopyText'

interface CliStatus {
  path: string
  installed: boolean
  current: boolean
}

const command = globalThis.window?.__DESKTOPGO_DEFAULTS__?.cli ?? 'desktopgo-cli'
const product = globalThis.window?.__DESKTOPGO_DEFAULTS__?.product ?? 'DesktopGo'
const cliLabel = `${product} CLI`

export function CliInstallCard({ compact = false }: { compact?: boolean } = {}) {
  const [status, setStatus] = useState<CliStatus>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const prompt = translate(
    '使用 {cli} 整理启动台的图标，把启动台的图标按照分类整理成文件夹，把图标排版整理美化，不要移动dock栏的图标。',
    { cli: command === 'desktopgo-cli' ? cliLabel : `${cliLabel} (${command})` }
  )
  const runHint = translate('保持 {product} 运行，在新终端中执行', { product })
  const { copied, copy } = useCopyText(prompt)
  useEffect(() => {
    let active = true
    void invoke<CliStatus>('cli_status', { install: false })
      .then(result => {
        if (active) setStatus(result)
      })
      .catch(error => {
        if (active) setError(String(error))
      })
      .finally(() => {
        if (active) setPending(false)
      })
    return () => {
      active = false
    }
  }, [])

  const install = async () => {
    setPending(true)
    setError('')
    try {
      setStatus(await invoke<CliStatus>('cli_status', { install: true }))
    } catch (error) {
      setError(String(error))
    } finally {
      setPending(false)
    }
  }

  const installButton = (
    <Button
      variant={compact ? 'outline' : 'default'}
      onClick={install}
      disabled={pending || status?.current}
    >
      <Terminal className="size-4" />
      {translate(
        pending
          ? '请稍候…'
          : status?.current
            ? 'CLI 已安装'
            : status?.installed
              ? '更新 CLI'
              : '安装 CLI'
      )}
    </Button>
  )
  if (compact) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{cliLabel}</h2>
          {installButton}
        </div>
        <p role="status" className="text-xs leading-5 text-muted-foreground">
          {status?.current
            ? runHint
            : translate(
                '让终端和外部 Agent 读取图标、预览并应用布局。安装会将命令目录加入当前用户的 PATH。'
              )}
          {status?.current && <code className="ml-1 select-text">{command} --help</code>}
        </p>
        {error && (
          <p role="alert" className="break-all text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    )
  }

  return (
    <SettingCard
      settingId="ai-cli"
      label={cliLabel}
      desc={translate(
        '让终端和外部 Agent 读取图标、预览并应用布局。安装会将命令目录加入当前用户的 PATH。'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1" role="status">
          <p className="select-text break-all text-xs text-muted-foreground">{status?.path}</p>
          {status?.current && (
            <>
              <p className="text-xs">{runHint}</p>
              <code className="select-text text-xs">{command} --help</code>
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        {installButton}
      </div>
      <div className="space-y-1.5 border-t border-border/70 pt-3">
        <div className="flex items-center justify-between gap-3">
          <h5 className="text-xs font-medium">{translate('交给外部 Agent 整理')}</h5>
          <Button type="button" size="sm" variant="outline" onClick={copy} disabled={copied}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span aria-live="polite">{translate(copied ? '已复制' : '复制提示词')}</span>
          </Button>
        </div>
        <p className="select-text break-words text-xs leading-5 text-muted-foreground">{prompt}</p>
      </div>
    </SettingCard>
  )
}
