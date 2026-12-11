import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '@/lib/i18n'
import { pickImportedFilesDirectory } from '@/lib/importedFilesDirectory'
import { getSetting, setSetting } from '@/lib/settingsStore'
import { Button } from '@/components/ui/button'
import { SettingCard, ToggleRow } from '@/components/ui/setting-components'

export function ImportedFilesSettings() {
  const [moveEnabled, setMoveEnabled] = useState(false)
  const [directory, setDirectory] = useState('')
  const [defaultDirectory, setDefaultDirectory] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      invoke<string>('get_imported_files_directory'),
      invoke<string>('get_default_imported_files_directory'),
      getSetting('moveDroppedFiles'),
    ])
      .then(([currentPath, defaultPath, enabled]) => {
        if (cancelled) return
        setDirectory(currentPath)
        setDefaultDirectory(defaultPath)
        setMoveEnabled(enabled)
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

  const handleToggle = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      await setSetting('moveDroppedFiles', enabled)
      setMoveEnabled(enabled)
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
          '开启后可移动拖入的本地文件。也可按住支持的图标，拖过启动台边界以移出文件。导入有风险的项目时会先要求确认。'
        )}
        checked={moveEnabled}
        disabled={!loaded || busy}
        onChange={enabled => void handleToggle(enabled)}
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
