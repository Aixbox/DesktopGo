import { int, obj, opt, str, type Static } from '@earendil-works/pi-schema'
import type { LayoutDraft, PlanDiff } from '../../contracts'
import type { WidgetItem } from '../../../icon-grid/model'

const id = str({ minLength: 1, maxLength: 256 })
const positive = int({ minimum: 1, maximum: 512 })
const label = str({ minLength: 1, maxLength: 80 })
const size = { spanX: positive, spanY: positive }
const destination = obj({
  page: opt(int({ minimum: 1 })),
  row: opt(positive),
  column: opt(positive),
  groupId: opt(id),
  position: opt(int({ minimum: 1 })),
})
export type Destination = Static<typeof destination>
export const widgetSchemas = {
  'widget.query': obj({
    offset: opt(int({ minimum: 0 })),
    limit: opt(int({ minimum: 1, maximum: 100 })),
    widgetId: opt(id),
  }),
  'widget.add': obj({ provider: id, label, ...size, destination }),
  'widget.configure': obj({ widgetId: id, label }),
  'widget.move': obj({ widgetId: id, destination }),
  'widget.resize': obj({ widgetId: id, ...size, destination: opt(destination) }),
  'widget.delete': obj({ widgetId: id }),
}
export type WidgetAction = keyof typeof widgetSchemas
export type WidgetCommand = {
  [K in WidgetAction]: { id: K; args: Static<(typeof widgetSchemas)[K]> }
}[WidgetAction]
export interface WidgetSnapshot {
  /** Durable W03 draft, never the Dock-off rendering projection. */
  preview: LayoutDraft
  protectedIds: readonly string[]
  /** Issue widget:<uuid> IDs in scope before planning. Consume atomically on stage. */
  reservedWidgetIds: readonly string[]
  /** Trusted optional platform templates. Never accept a binding ID or bounds from the caller. */
  templates?: readonly Pick<
    WidgetItem,
    'provider' | 'minSpanX' | 'minSpanY' | 'maxSpanX' | 'maxSpanY'
  >[]
  unavailableProviders?: readonly string[]
}
export interface WidgetChange {
  before: LayoutDraft
  preview: LayoutDraft
  diffs: Extract<PlanDiff, { kind: 'action' }>[]
  targetIds: string[]
  createdIds: string[]
  alternatives: Destination[]
  blocked?: 'occupied' | 'out-of-bounds'
}
export const widgetMessages = {
  'widget.query': ['查询组件、尺寸和配置', 'List widgets, sizes and configuration'],
  'widget.add': ['添加组件占位卡（不启动服务）', 'Add a widget placeholder, not a running service'],
  'widget.configure': ['更改组件标签', 'Change widget label'],
  'widget.move': ['跨页或侧栏移动组件', 'Move widget across pages or sidebar groups'],
  'widget.resize': ['调整组件大小', 'Resize widget'],
  'widget.delete': ['从布局移除组件', 'Remove widget from layout'],
} as const
export const widgetCoverage = (Object.keys(widgetSchemas) as WidgetAction[]).map(
  key =>
    ({
      key,
      entry: `WidgetTile · ${widgetMessages[key][0]}`,
      capabilities: [key],
      desktopGoCli: [key],
      authorization:
        key === 'widget.query'
          ? { risk: 'L0', handling: 'read' }
          : { risk: 'L1', handling: 'preview-only' },
      priority: 'P1',
      gap: null,
      tests: ['RES-04', `RES-04:${key}`],
    }) as const
)
