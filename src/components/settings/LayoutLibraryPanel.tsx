import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { History, Pencil, Save, Trash2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { VersionActions } from '../layout-library/VersionActions'
import { saveNamed } from '../layout-library/versions'
import { libraryText as t } from '../layout-library/messages'
import { LayoutNameDialog } from '@/components/layout-library/LayoutNameDialog'
import { LayoutHoverPreview } from '@/components/layout-library/LayoutHoverPreview'
import { LayoutThumbnailView } from '@/components/layout-library/LayoutThumbnailView'
import { useLayoutHoverPreview } from '@/components/layout-library/useLayoutHoverPreview'
import { useIconStore } from '@/stores/iconStore'
import { deleteConfirmedVersion } from '../layout-library/useLayoutLibraryController'
import {
  formatLayoutVersionTime,
  listLayoutVersions,
  renameLayoutVersion,
  type LayoutLibraryScope,
  type LayoutVersionMeta,
} from '@/components/layout-library/layoutLibrary'

type DialogState = { mode: 'save' } | { mode: 'rename'; version: LayoutVersionMeta } | null

/** 设置页的布局库：保存当前布局、重命名、删除。应用布局在启动台侧栏里做。 */
export function LayoutLibraryPanel() {
  const toast = useToast()
  const icons = useIconStore(state => state.icons)
  const [versions, setVersions] = useState<LayoutVersionMeta[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [scope, setScope] = useState<LayoutLibraryScope>('paged')
  const [refresh, setRefresh] = useState(0)
  const loading = versions === null
  const deletionPending = useRef(false)
  const viewRevision = useRef(0)
  useLayoutEffect(() => {
    const view = viewRevision
    return () => {
      view.current++
    }
  }, [scope, refresh, versions])
  // 列表里的缩略图只有几十像素宽，悬停时弹一张放大的看细节。
  const hoverPreview = useLayoutHoverPreview()
  // 缩略图要按 id 取真实图标，列表本身不带图。
  const iconImages = useMemo(() => new Map(icons.map(icon => [icon.id, icon.icon_base64])), [icons])

  const reportError = useCallback(
    (message: string, error: unknown) => {
      console.error(message, error)
      toast.error(`${message}：${String(error)}`, {
        key: 'settings-layout-library',
        title: translate('布局库'),
      })
    },
    [toast]
  )

  const reload = () => setRefresh(n => n + 1)
  useEffect(() => {
    let disposed = false
    void listLayoutVersions(scope)
      .then(rows => {
        if (!disposed) setVersions(rows)
      })
      .catch(error => {
        if (!disposed) reportError(translate('加载布局库失败，请重试。'), error)
      })
    return () => {
      disposed = true
    }
  }, [reportError, refresh, scope])

  // 设置页是独立窗口，图标库要自己拉一次，不然缩略图全是占位块。
  const fetchIcons = useIconStore(state => state.fetchIcons)
  useEffect(() => {
    if (icons.length === 0) void fetchIcons()
  }, [fetchIcons, icons.length])

  // 缩略图按当前图标尺寸和标题行数还原间距，设置页得先把这些设置读进 store。
  const hydrateSettings = useIconStore(state => state.hydrateSettings)
  useEffect(() => {
    void hydrateSettings()
  }, [hydrateSettings])

  const allVersions = versions?.filter(v => v.scope === scope) ?? []
  const savedVersions = allVersions.filter(version => version.kind === 'saved')
  const historyVersions = allVersions.filter(version => version.kind === 'auto')

  const handleSaveCurrent = async (name: string) => {
    try {
      await saveNamed(scope, name)
      setDialog(null)
      reload()
      toast.success(translate('已保存布局「{name}」。', { name }), {
        key: 'settings-layout-library',
        title: translate('布局库'),
      })
    } catch (error) {
      reportError(translate('保存布局失败'), error)
    }
  }

  const handleRename = async (name: string) => {
    if (dialog?.mode !== 'rename') return
    try {
      await renameLayoutVersion(dialog.version.id, name, dialog.version)
      setDialog(null)
      reload()
    } catch (error) {
      reportError(translate('重命名失败'), error)
    }
  }

  const handleDelete = async (version: LayoutVersionMeta) => {
    if (deletionPending.current) return
    deletionPending.current = true
    const view = viewRevision.current
    setBusy(true)
    try {
      if (await deleteConfirmedVersion(scope, version, () => viewRevision.current === view))
        reload()
    } catch (error) {
      reportError(translate('删除布局失败'), error)
    } finally {
      deletionPending.current = false
      setBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      <section data-setting-id="saved-layouts" aria-labelledby="settings-layout-library-heading">
        <div className="mb-4 border-b border-border/70 pb-3">
          <h2 id="settings-layout-library-heading" className="text-base font-semibold">
            {translate('布局库')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('分别保存分页和侧栏布局，在启动台预览并应用。')}
          </p>
          <div className="mt-3 flex gap-2">
            {(['paged', 'scroll'] as const).map(mode => (
              <Button
                key={mode}
                size="sm"
                aria-pressed={scope === mode}
                disabled={busy}
                variant={scope === mode ? 'default' : 'outline'}
                onClick={() => {
                  hoverPreview.hide()
                  setScope(mode)
                }}
              >
                {mode === 'paged' ? translate('分页网格') : translate('侧栏分组')}
              </Button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-muted-foreground">{translate('已保存布局')}</h3>
            <Button size="sm" variant="outline" onClick={() => setDialog({ mode: 'save' })}>
              <Save className="h-3.5 w-3.5" />
              {translate('保存当前布局')}
            </Button>
          </div>

          <div className="divide-y divide-border/70 overflow-hidden rounded-card border border-border/80 bg-card">
            {loading ? (
              <p className="px-4 py-4 text-xs text-muted-foreground">{translate('正在加载...')}</p>
            ) : savedVersions.length === 0 ? (
              <p className="px-4 py-4 text-xs text-muted-foreground">
                {translate('还没有保存的布局。点右上角把现在的摆放存下来。')}
              </p>
            ) : (
              savedVersions.map(version => (
                <div
                  key={version.id}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                  onMouseEnter={event => hoverPreview.show(event.currentTarget, version.thumbnail)}
                  onMouseLeave={hoverPreview.hide}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <LayoutThumbnailView
                      thumbnail={version.thumbnail}
                      iconImages={iconImages}
                      className="h-10 w-[72px] shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {version.name?.trim() || translate('未命名布局')}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {translate('{count} 个图标', { count: version.iconCount })} ·{' '}
                        {formatLayoutVersionTime(version.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <VersionActions
                      scope={scope}
                      version={version}
                      versions={allVersions}
                      reload={reload}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      onClick={() => {
                        hoverPreview.hide()
                        setDialog({ mode: 'rename', version })
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {translate('重命名')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-muted-foreground hover:text-red-500"
                      disabled={busy}
                      onClick={() => {
                        hoverPreview.hide()
                        void handleDelete(version)
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {translate('删除')}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      <section data-setting-id="layout-history" aria-labelledby="settings-layout-history-heading">
        <div className="mb-3 flex items-center gap-2 border-b border-border/70 pb-3">
          <History className="h-4 w-4 text-muted-foreground" />
          <h2 id="settings-layout-history-heading" className="text-base font-semibold">
            {translate('历史布局')}
          </h2>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          {translate('每次改动布局都会自动留一份快照，只保留最近 {count} 份。', { count: 50 })}
        </p>
        <div className="divide-y divide-border/70 overflow-hidden rounded-card border border-border/80 bg-card">
          {loading ? (
            <p className="px-4 py-4 text-xs text-muted-foreground">{translate('正在加载...')}</p>
          ) : historyVersions.length === 0 ? (
            <p className="px-4 py-4 text-xs text-muted-foreground">
              {translate('还没有历史快照，改动布局后会自动记录。')}
            </p>
          ) : (
            historyVersions.map(version => (
              <div
                key={version.id}
                className="flex items-center justify-between gap-3 px-4 py-2.5"
                onMouseEnter={event => hoverPreview.show(event.currentTarget, version.thumbnail)}
                onMouseLeave={hoverPreview.hide}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <LayoutThumbnailView
                    thumbnail={version.thumbnail}
                    iconImages={iconImages}
                    className="h-8 w-16 shrink-0"
                  />
                  <span className="truncate text-sm">
                    {version.name?.trim() || formatLayoutVersionTime(version.createdAt)}
                  </span>
                </div>
                <VersionActions
                  scope={scope}
                  version={version}
                  versions={allVersions}
                  reload={reload}
                />
                <span className="shrink-0 text-xs text-muted-foreground">
                  {translate('{count} 个图标', { count: version.iconCount })}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {hoverPreview.anchor ? (
        <LayoutHoverPreview anchor={hoverPreview.anchor} iconImages={iconImages} />
      ) : null}

      {dialog ? (
        <LayoutNameDialog
          title={dialog.mode === 'rename' ? translate('重命名布局') : translate('保存当前布局')}
          description={
            dialog.mode === 'rename'
              ? translate('换个好记的名字，启动台的布局库里会同步显示。')
              : t('给这份布局起个名字。')
          }
          initialName={dialog.mode === 'rename' ? (dialog.version.name ?? '') : ''}
          confirmLabel={translate('保存')}
          onCancel={() => setDialog(null)}
          onConfirm={dialog.mode === 'rename' ? handleRename : handleSaveCurrent}
        />
      ) : null}
    </div>
  )
}
