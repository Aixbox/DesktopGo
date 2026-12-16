import { useId, useState } from 'react'
import { ChevronRight, LayoutGrid, PencilLine, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { AiOrganizeSnapshot } from '@/lib/aiOrganizeSessions'
import { Button } from '../ui/button'
import {
  AiOrganizeSnapshotPreview,
  type AiOrganizeSnapshotPreviewProps,
} from './AiOrganizeSnapshotPreview'
import { formatSessionTime, type AiOrganizePhase } from './aiOrganizePanelModel'

interface AiOrganizeMessagePreviewProps extends Omit<AiOrganizeSnapshotPreviewProps, 'canEdit'> {
  snapshotIndex: number
  selecting?: boolean
  editingSnapshotId: string | null
  phase: AiOrganizePhase
  onPreviewSnapshot: (snapshot: AiOrganizeSnapshot) => void
  onInsertEditCommand: (snapshot: AiOrganizeSnapshot) => void | Promise<void>
  onExitEditSnapshot: (snapshotId: string) => void
  onArrangeLayout?: (mode: 'balanced' | 'compact' | 'zones' | 'folders_only') => void
  paged?: boolean
}

function planSummary({
  snapshot,
  groups,
  isActive,
}: Pick<AiOrganizeSnapshotPreviewProps, 'snapshot' | 'isActive' | 'groups'>) {
  const count = isActive ? groups.length : snapshot.groups.length
  const icons = isActive
    ? groups.reduce((total, group) => total + group.iconKeys.length, 0)
    : snapshot.groups.reduce((total, group) => total + group.icon_keys.length, 0)
  const websites = snapshot.websiteAdditions?.length ?? 0
  return [
    count && translate('{count} 个分组 · {icons} 个图标', { count, icons }),
    websites && translate('{count} 个网页', { count: websites }),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function AiOrganizeMessagePreview({
  snapshotIndex,
  selecting,
  editingSnapshotId,
  phase,
  onPreviewSnapshot,
  onInsertEditCommand,
  onExitEditSnapshot,
  onArrangeLayout,
  paged,
  ...preview
}: AiOrganizeMessagePreviewProps) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const { snapshot, isActive } = preview
  const editing = isActive && editingSnapshotId === snapshot.id
  const busy = selecting || phase === 'loading' || phase === 'applying'
  const summary = planSummary(preview)
  const hasLayout = Boolean(summary || snapshot.layout || editing)

  return (
    <section className="mt-2 overflow-hidden rounded-xl border border-border/80 bg-muted/25">
      <div className="flex items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(open => !open)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-button px-1.5 py-1 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LayoutGrid aria-hidden="true" className="accent-foreground size-4 shrink-0" />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[13px] font-semibold leading-5">{translate('整理方案')}</span>
            <span
              className={
                isActive ? 'accent-foreground text-xs font-medium' : 'text-xs text-muted-foreground'
              }
            >
              {translate(isActive ? '已选第 {index} 版' : '第 {index} 版', {
                index: snapshot.planNumber ?? snapshotIndex + 1,
              })}
            </span>
            {summary && (
              <span className="text-xs tabular-nums text-muted-foreground">{summary}</span>
            )}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={`size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`}
          />
        </button>
        {hasLayout && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            title={translate(editing ? '退出修改' : '将此布局加入修改上下文')}
            className="accent-tonal h-7 shrink-0 gap-1.5 px-2.5 hover:bg-primary/15 [&_svg]:size-3.5"
            onClick={() =>
              editing ? onExitEditSnapshot(snapshot.id) : void onInsertEditCommand(snapshot)
            }
          >
            {editing ? <X aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
            {translate(editing ? '退出修改' : '修改布局')}
          </Button>
        )}
        {!isActive && hasLayout && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 shrink-0 px-2"
            title={translate('在启动台预览')}
            disabled={busy}
            onClick={() => onPreviewSnapshot(snapshot)}
          >
            {translate('预览')}
          </Button>
        )}
      </div>
      <div id={detailsId} hidden={!expanded} className="border-t border-border/60 px-3 py-3">
        {expanded && (
          <>
            {isActive && !busy && phase === 'preview' && onArrangeLayout && (
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                <span className="mr-auto text-xs text-muted-foreground">
                  {translate('保留分组，调整位置')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  title={translate(
                    paged
                      ? '上方放文件夹，下方放独立图标，左右留出间隔'
                      : '常用入口优先，分类和独立图标尽量分行'
                  )}
                  className="h-7 shrink-0 px-2"
                  onClick={() => onArrangeLayout(paged ? 'zones' : 'balanced')}
                >
                  {translate(paged ? '四区排版' : '智能排版')}
                </Button>
                {paged && preview.groups.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    title={translate('独立图标和组件从后续页面开始排列')}
                    className="h-7 shrink-0 px-2"
                    onClick={() => onArrangeLayout('folders_only')}
                  >
                    {translate('首页只放文件夹')}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  title={translate('文件夹在前，从首页开始填补空位')}
                  className="h-7 shrink-0 px-2"
                  onClick={() => onArrangeLayout('compact')}
                >
                  {translate('紧凑排列')}
                </Button>
              </div>
            )}
            <AiOrganizeSnapshotPreview {...preview} canEdit={editing && !busy} />
            <div className="mt-3 truncate text-[11px] text-muted-foreground">
              {formatSessionTime(snapshot.createdAt)}
            </div>
          </>
        )}
      </div>
    </section>
  )
}
