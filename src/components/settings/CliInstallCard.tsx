import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Terminal } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { Button } from '../ui/button'
import { SettingCard } from '../ui/setting-components'

interface CliStatus {
  path: string
  installed: boolean
  current: boolean
}

export function CliInstallCard() {
  const [status, setStatus] = useState<CliStatus>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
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

  return (
    <SettingCard
      settingId="ai-cli"
      label="DesktopGo CLI"
      desc={translate(
        '让终端和外部 Agent 读取图标、预览并应用布局。安装会将命令目录加入当前用户的 PATH。'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1" role="status">
          <p className="break-all text-xs text-muted-foreground">{status?.path}</p>
          {status?.current && (
            <>
              <p className="text-xs">{translate('保持 DesktopGo 运行，在新终端中执行')}</p>
              <code className="select-text text-xs">desktopgo-cli --help</code>
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <Button onClick={install} disabled={pending || status?.current}>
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
      </div>
    </SettingCard>
  )
}
