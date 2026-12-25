import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '@/lib/i18n'
import { pickImportedFilesDirectory } from '@/lib/importedFilesDirectory'
import { getSetting, setSetting } from '@/lib/settingsStore'
import { subscribeSettings } from '../ai/effects/sync'
import { Button } from '@/components/ui/button'
import { SettingCard, ToggleRow } from '@/components/ui/setting-components'

export function ImportedFilesSettings() {
  const [moveEnabled, setMoveEnabled] = useState(false)
  const [hideOnDragOut, setHideOnDragOut] = useState(false)
  const [directory, setDirectory] = useState('')
  const [defaultDirectory, setDefaultDirectory] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!loaded || busy) return
    return subscribeSettings(['hideOnIconDragOut'], async (_, current) => {
      const enabled = await invoke<boolean | null>('get_drag_out_hide_policy')
      if (current() && typeof enabled === 'boolean') setHideOnDragOut(enabled)
    })
  }, [loaded, busy])

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      invoke<string>('get_imported_files_directory'),
      invoke<string>('get_default_imported_files_directory'),
      getSetting('moveDroppedFiles'),
      getSetting('hideOnIconDragOut'),
    ])
      .then(([currentPath, defaultPath, enabled, hide]) => {
        if (cancelled) return
        setDirectory(currentPath)
        setDefaultDirectory(defaultPath)
        setMoveEnabled(enabled)
        setHideOnDragOut(hide)
        setLoaded(true)
      })
      .catch(loadError => {
        if (!cancelled) setError(String(loadError))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const updateDirectory = async (restore: boolean) => {
    setBusy(true)
    setError('')
    try {
      const path = restore
        ? await invoke<string>('set_imported_files_directory', { path: '' })
        : await pickImportedFilesDirectory()
      if (path !== null) setDirectory(path)
    } catch (saveError) {
      setError(`${translate('保存导入目录失败')} · ${String(saveError)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (key: 'moveDroppedFiles' | 'hideOnIconDragOut', enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      await setSetting(key, enabled)
      if (key === 'moveDroppedFiles') setMoveEnabled(enabled)
      else setHideOnDragOut(enabled)
    } catch (saveError) {
      setError(String(saveError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <ToggleRow
        settingId="move-dropped-files"
        title={translate('拖入时移动源文件')}
        description={translate(
          '开启后，拖入时移动源文件，也可将图标拖出启动台。拖到桌面或资源管理器时移动文件，拖到微信、QQ 等应用时复制文件。'
        )}
        checked={moveEnabled}
        disabled={!loaded || busy}
        onChange={enabled => void handleToggle('moveDroppedFiles', enabled)}
      />
      <ToggleRow
        settingId="hide-on-icon-drag-out"
        title={translate('拖出图标时关闭启动台')}
        description={translate(
          '拖出时收起窗口，方便放到窗口下方的桌面或应用。取消拖放时恢复窗口。'
        )}
        checked={hideOnDragOut}
        disabled={!loaded || busy || !moveEnabled}
        onChange={enabled => void handleToggle('hideOnIconDragOut', enabled)}
      />
      <SettingCard settingId="import-folder" label={translate('选择导入文件夹')}>
        {directory ? (
          <p className="break-all text-xs text-muted-foreground">
            {translate('当前导入目录：{path}', { path: directory })}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="break-all text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void updateDirectory(false)}
          >
            {translate('更改导入目录')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !defaultDirectory || directory === defaultDirectory}
            onClick={() => void updateDirectory(true)}
          >
            {translate('恢复默认路径')}
          </Button>
        </div>
      </SettingCard>
    </>
  )
}
