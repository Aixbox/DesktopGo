import { useRef, useState, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, RotateCcw } from 'lucide-react'
import { useAiOrganizeConfig } from '@/components/ai/useAiOrganizeConfig'
import { CliInstallCard } from '@/components/settings/CliInstallCard'
import {
  buildShortcutFromKeyDown,
  formatShortcutForInput,
  normalizeShortcutDraftText,
} from '@/components/settings/shortcut'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl, SwitchButton } from '@/components/ui/setting-components'
import { isAiConfigReady } from '@/lib/aiConfigStore'
import { useI18n } from '@/lib/i18n'
import { chooseImportedFilesDirectory } from '@/lib/importedFilesDirectory'
import { DEFAULT_LAUNCHPAD_SHORTCUT } from '@/lib/settingsStore'
import type { PreferencesProps } from './guideSteps'

export function FileOptions({
  draft,
  setDraft,
  defaultDirectory,
}: PreferencesProps & { defaultDirectory: string }) {
  const { t } = useI18n()
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const selectDirectory = async () => {
    setPicking(true)
    setError('')
    try {
      const path = await chooseImportedFilesDirectory()
      if (path !== null) setDraft(current => ({ ...current, importedFilesDirectory: path }))
    } catch (reason) {
      setError(String(reason))
    } finally {
      setPicking(false)
      // 系统文件夹选择器会使自动隐藏的主窗口失焦，取消选择也要回到引导。
      if (document.hidden) void invoke('activate_main_window').catch(console.error)
    }
  }
  return (
    <>
      <label className="onboarding-row cursor-pointer">
        <span>{t('拖入时移动源文件')}</span>
        <SwitchButton
          checked={draft.moveDroppedFiles}
          onChange={moveDroppedFiles => setDraft({ ...draft, moveDroppedFiles })}
        />
      </label>
      <div className="onboarding-row">
        <div className="min-w-0 space-y-3">
          <h2>{t('选择导入文件夹')}</h2>
          <p
            aria-live="polite"
            className="select-text break-all text-sm font-normal text-muted-foreground"
          >
            {draft.importedFilesDirectory || defaultDirectory || t('默认导入目录')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={picking} onClick={() => void selectDirectory()}>
              <FolderOpen />
              {t('更改导入目录')}
            </Button>
            <Button
              variant="ghost"
              disabled={picking || !draft.importedFilesDirectory}
              onClick={() => setDraft({ ...draft, importedFilesDirectory: '' })}
            >
              {t('恢复默认路径')}
            </Button>
          </div>
          {error && (
            <p role="alert" className="break-all text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
    </>
  )
}

function ShortcutInput({ draft, setDraft }: PreferencesProps) {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')
  const update = (launchpadShortcut: string) => {
    setError('')
    setRecording(false)
    setDraft({ ...draft, launchpadShortcut })
  }
  const record = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!recording) return
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setRecording(false)
      setError('')
      return
    }
    if (event.repeat || ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return
    const result = buildShortcutFromKeyDown(event)
    if (result.shortcut) update(result.shortcut)
    else setError(result.error ?? t('未能识别该快捷键。'))
  }
  return (
    <div className="onboarding-row">
      <div className="w-full space-y-2">
        <label htmlFor="guide-shortcut">{t('启动台快捷键')}</label>
        <div className="flex items-center gap-2">
          <Input
            ref={input}
            id="guide-shortcut"
            spellCheck={false}
            placeholder={t('可手动输入，例如 Ctrl+Space')}
            value={recording ? t('请按下新的组合键') : draft.launchpadShortcut}
            onChange={event => {
              if (!recording) update(event.target.value)
            }}
            onKeyDown={record}
            onBlur={() => {
              setRecording(false)
              const shortcut = normalizeShortcutDraftText(draft.launchpadShortcut)
              if (shortcut !== draft.launchpadShortcut) update(shortcut)
            }}
          />
          <Button
            variant="outline"
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              setError('')
              setRecording(!recording)
              input.current?.focus()
            }}
          >
            {recording ? t('取消录制') : t('录制快捷键')}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={t('恢复默认')}
            title={t('恢复默认')}
            onClick={() => update(formatShortcutForInput(DEFAULT_LAUNCHPAD_SHORTCUT))}
          >
            <RotateCcw />
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

export function ShortcutOptions({ draft, setDraft }: PreferencesProps) {
  const { t } = useI18n()
  return (
    <>
      <ShortcutInput draft={draft} setDraft={setDraft} />
      <label className="onboarding-row cursor-pointer">
        <span>{t('开机自启')}</span>
        <SwitchButton
          checked={draft.launchOnStartup}
          onChange={launchOnStartup => setDraft({ ...draft, launchOnStartup })}
        />
      </label>
      <div className="onboarding-row">
        {t('打开启动台时默认焦点')}
        <SegmentedControl
          ariaLabel={t('打开启动台时默认焦点')}
          value={draft.launchpadOpenFocusTarget}
          onChange={launchpadOpenFocusTarget => setDraft({ ...draft, launchpadOpenFocusTarget })}
          options={[
            { value: 'launchpad', label: t('显示图标') },
            { value: 'search', label: t('聚焦搜索栏') },
          ]}
        />
      </div>
    </>
  )
}

export function AiSetup() {
  const { t } = useI18n()
  const { aiConfig } = useAiOrganizeConfig(true)
  const model = aiConfig && isAiConfigReady(aiConfig) ? aiConfig.model : ''
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const configureModel = async () => {
    setOpening(true)
    setError('')
    try {
      await invoke('create_settings_window', { returnToMain: true, tab: 'ai' })
      await invoke('activate_settings_window')
    } catch (reason) {
      setError(String(reason))
    } finally {
      setOpening(false)
    }
  }
  return (
    <div className="space-y-5 font-normal">
      <CliInstallCard compact />
      <div className="space-y-2 border-t border-border pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{t('内置 AI 助手')}</h2>
          <Button variant="outline" disabled={opening} onClick={() => void configureModel()}>
            {t('配置模型')}
          </Button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t('在设置中选择服务商、填写 API Key 并保存模型，关闭设置后继续引导。')}
        </p>
        {model && (
          <p role="status" className="break-all text-xs">
            {t('当前模型：{model}', { model })}
          </p>
        )}
        {error && (
          <p role="alert" className="break-all text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {t('两项均可跳过。CLI 安装和模型保存会立即生效。')}
      </p>
    </div>
  )
}
