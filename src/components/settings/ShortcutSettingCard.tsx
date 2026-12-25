import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingCard } from '@/components/ui/setting-components'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import {
  getShortcutStatus,
  updateShortcut,
  type ShortcutKey,
  type ShortcutStatus,
} from '@/lib/launchpadShortcut'
import {
  DEFAULT_LAUNCHPAD_SHORTCUT,
  DEFAULT_SEARCH_SHORTCUT,
  getSetting,
  peekSetting,
} from '@/lib/settingsStore'
import { subscribeSettings } from '../ai/effects/sync'
import { cn } from '@/lib/utils'
import { useShortcutCapture } from './useShortcutCapture'
import {
  formatShortcutForDisplay,
  formatShortcutForInput,
  normalizeShortcutDraftText,
} from './shortcut'

const shortcuts = {
  launchpadShortcut: {
    label: '启动台快捷键',
    description: '打开启动台，按下方的默认焦点设置显示图标或聚焦搜索栏。',
    defaultKey: DEFAULT_LAUNCHPAD_SHORTCUT,
    retry: '释放占用后可重新保存原快捷键，或改用其他组合。',
    saved: '启动台快捷键已更新为 {shortcut}。',
  },
  searchShortcut: {
    label: '独立搜索框快捷键',
    description: '直接打开独立搜索框，输入关键词搜索应用和文件。',
    defaultKey: DEFAULT_SEARCH_SHORTCUT,
    retry: '请检查是否与启动台快捷键或其他应用冲突，释放占用后重新保存，或改用其他组合。',
    saved: '独立搜索框快捷键已更新为 {shortcut}。',
  },
}

interface ShortcutSettingProps {
  settingId: string
  shortcutKey: ShortcutKey
  recording: boolean
  setRecording: (key: ShortcutKey | null) => void
}

function useShortcutSetting(key: ShortcutKey, recording: boolean) {
  const definition = shortcuts[key]
  const [saved, setSaved] = useState(definition.defaultKey)
  const [draft, setDraft] = useState(formatShortcutForInput(definition.defaultKey))
  const [status, setStatus] = useState<ShortcutStatus | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const toast = useToast()
  const notice = { title: translate(definition.label), key }

  useEffect(() => {
    let disposed = false
    void Promise.all([getSetting(key), getShortcutStatus(key).catch(() => null)])
      .then(([preference, registration]) => {
        if (disposed) return
        setSaved(preference)
        setDraft(formatShortcutForInput(preference))
        setStatus(registration)
      })
      .catch(error => console.error('Failed to read shortcut settings:', error))
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [key])

  const changed = normalizeShortcutDraftText(draft) !== formatShortcutForInput(saved)
  const unavailable = Boolean(status?.unavailable.length)
  const busy = saving || loading
  useEffect(() => {
    if (typeof document === 'undefined' || busy || recording || changed) return
    return subscribeSettings([key], async (_, current) => {
      const [preference, live] = await Promise.all([peekSetting(key), getShortcutStatus(key)])
      if (!current() || preference === null) return
      setSaved(preference)
      setDraft(formatShortcutForInput(preference))
      setStatus(live)
    })
  }, [busy, changed, key, recording])

  const save = async () => {
    if (busy) return
    const value = changed ? normalizeShortcutDraftText(draft) : saved
    if (!value) {
      toast.error(translate('请输入快捷键，例如 Ctrl+Space 或 Ctrl+Alt+K。'), notice)
      return
    }
    setSaving(true)
    try {
      const normalized = await updateShortcut(key, value)
      setSaved(normalized)
      setDraft(formatShortcutForInput(normalized))
      setStatus({ active: normalized, unavailable: [] })
      toast.success(
        translate(definition.saved, { shortcut: formatShortcutForDisplay(normalized) }),
        notice
      )
    } catch (error) {
      toast.error(translate('保存快捷键失败：{error}', { error: translate(String(error)) }), notice)
    } finally {
      setSaving(false)
    }
  }
  return {
    draft,
    setDraft,
    changed,
    busy,
    saving,
    loading,
    save,
    saved,
    status,
    unavailable,
    notice,
  }
}

function ShortcutIndicators({
  editor,
  recording,
}: {
  editor: ReturnType<typeof useShortcutSetting>
  recording: boolean
}) {
  const { status, unavailable, loading, draft, changed } = editor
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {!status && !loading && (
        <span role="alert">{translate('无法读取快捷键状态，请重新打开设置。')}</span>
      )}
      {status && unavailable && (
        <span role="status" className="min-w-0 break-words text-amber-700 dark:text-amber-300">
          {translate('未生效：{shortcut}', {
            shortcut: status.unavailable.map(formatShortcutForDisplay).join(' / '),
          })}{' '}
          {translate(shortcuts[editor.notice.key].retry)}
        </span>
      )}
      {status?.active && (
        <span className="rounded-full border border-border/80 bg-background px-2.5 py-1">
          {translate(unavailable ? '本次使用：{shortcut}' : '当前生效：{shortcut}', {
            shortcut: formatShortcutForDisplay(status.active),
          })}
        </span>
      )}
      {changed && (
        <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2.5 py-1 text-amber-700 dark:text-amber-300">
          {translate('待保存：{shortcut}', { shortcut: formatShortcutForDisplay(draft) })}
        </span>
      )}
      {recording && (
        <span className="accent-tonal rounded-full border px-2.5 py-1">{translate('录制中')}</span>
      )}
    </div>
  )
}

function useShortcutRecording(
  props: ShortcutSettingProps,
  editor: ReturnType<typeof useShortcutSetting>
) {
  const input = useRef<HTMLInputElement>(null)
  const { recording, shortcutKey, setRecording } = props
  const toast = useToast()
  function toggleRecording() {
    setRecording(recording ? null : shortcutKey)
    if (recording) return
    input.current?.focus()
    toast.info(translate('开始录制快捷键，请按下新的组合键。'), editor.notice)
  }
  const capture = useShortcutCapture({
    shortcutKey,
    recording,
    cancel: () => setRecording(null),
    error: message => toast.error(message, editor.notice),
    capture: shortcut => {
      editor.setDraft(shortcut)
      setRecording(null)
      toast.success(
        translate('已捕获 {shortcut}，点击“保存快捷键”后生效。', {
          shortcut: formatShortcutForDisplay(shortcut),
        }),
        editor.notice
      )
    },
  })
  function restoreDefault() {
    setRecording(null)
    const { setDraft, notice, saved, unavailable } = editor
    const definition = shortcuts[shortcutKey]
    setDraft(formatShortcutForInput(definition.defaultKey))
    const isDefault =
      formatShortcutForInput(saved) === formatShortcutForInput(definition.defaultKey)
    toast.info(
      translate(
        isDefault && !unavailable
          ? '当前已经是默认快捷键：{shortcut}。'
          : '已恢复默认值 {shortcut}，点击“保存快捷键”后生效。',
        { shortcut: formatShortcutForDisplay(definition.defaultKey) }
      ),
      notice
    )
  }
  return { input, ...capture, toggleRecording, restoreDefault }
}

export function ShortcutSettingCard(props: ShortcutSettingProps) {
  const { shortcutKey, settingId, recording, setRecording } = props
  const editor = useShortcutSetting(shortcutKey, recording)
  const { input, onKeyDown, onKeyUp, doubleCtrl, toggleRecording, restoreDefault } =
    useShortcutRecording(props, editor)
  return (
    <SettingCard
      settingId={settingId}
      label={editor.notice.title}
      desc={
        doubleCtrl
          ? translate('可录制组合键，也可以快速连按两次 Ctrl（Ctrl+Ctrl）打开独立搜索框。')
          : translate(shortcuts[shortcutKey].description)
      }
    >
      <ShortcutIndicators editor={editor} recording={recording} />
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center">
        <Input
          ref={input}
          aria-label={editor.notice.title}
          value={recording ? translate('请按下新的组合键') : editor.draft}
          placeholder={shortcuts[shortcutKey].defaultKey}
          disabled={editor.busy}
          readOnly={recording}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          onChange={event => editor.setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onBlur={() => {
            if (recording) setRecording(null)
          }}
          className={cn('font-medium', recording && 'border-ring/60 ring-2 ring-ring/15')}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={recording ? 'secondary' : 'outline'}
            onMouseDown={event => event.preventDefault()}
            onClick={toggleRecording}
            disabled={editor.busy}
          >
            {recording ? translate('取消录制') : translate('录制快捷键')}
          </Button>
          <Button
            type="button"
            onClick={() => void editor.save()}
            disabled={editor.busy || recording || (!editor.changed && !editor.unavailable)}
          >
            {editor.saving ? translate('保存中...') : translate('保存快捷键')}
          </Button>
          <Button type="button" variant="outline" onClick={restoreDefault} disabled={editor.busy}>
            {translate('恢复默认')}
          </Button>
        </div>
      </div>
    </SettingCard>
  )
}
