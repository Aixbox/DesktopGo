import { useEffect, useState } from 'react'
import { LockKeyhole, Plus, Minus } from 'lucide-react'
import { hiddenIcons } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { getSetting, setSetting } from '@/lib/settingsStore'
import { Button } from '../ui/button'
import { SettingCard } from '../ui/setting-components'
import { useToast } from '../ui/toast'

export function HiddenIconSettings({ configured }: { configured?: boolean }) {
  const [added, setAdded] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => {
    void getSetting('showHiddenIconsEntry')
      .then(setAdded)
      .catch(() => {
        toast.error(translate('无法读取启动台入口设置。'))
      })
  }, [toast])

  async function toggle() {
    if (added === undefined || busy) return
    setBusy(true)
    try {
      await setSetting('showHiddenIconsEntry', !added)
      setAdded(!added)
    } catch {
      toast.error(translate('设置保存失败，请稍后重试。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCard
      settingId="hidden-icons"
      label={translate('隐藏图标')}
      desc={translate('仅隐藏启动台图标，源文件仍可从系统访问。每次查看隐藏图标都需要密码。')}
    >
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => void hiddenIcons.request('manage')}>
          <LockKeyhole className="h-3.5 w-3.5" />
          {translate(configured ? '修改密码' : '设置密码')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || added === undefined || (!added && !configured)}
          onClick={() => void toggle()}
        >
          {added ? <Minus className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {translate(added ? '移除启动台入口' : '添加到启动台')}
        </Button>
      </div>
    </SettingCard>
  )
}
