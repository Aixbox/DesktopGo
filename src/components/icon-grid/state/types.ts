import type { DesktopIcon } from '../../../types'
import type { DragContext, GridItem, HoverZone } from '../model'
import type { DragOutOrigin } from '../domain/directIconDragOut'

export interface DragState {
  context: DragContext
  sourceFolderId: string | null
  pointerId: number
  dragStartedAt: number
  draggingId: string
  draggingItem: GridItem
  draggingIds: string[]
  dragOutOrigin?: DragOutOrigin
  pointerX: number
  pointerY: number
  offsetX: number
  offsetY: number
  workingOrder: Array<string | null>
  /** Stable layout before the active icon or folder reorder preview began. */
  evasionBaseOrder?: Array<string | null> | null
  scrollGroupOrder?: string[] | null
  sourceSlotIndex: number | null
  previewSlotIndex: number | null
  dockPreviewIndex: number | null
  hoverTargetId: string | null
  /** Reorder cell, or the footprint anchor when dragging a folder. */
  hoverTargetIndex?: number | null
  /** Last cell whose pending reorder alarm fired; cleared after leaving that cell. */
  lastReorderCellIndex?: number | null
  hoverZone: HoverZone | null
  hoverIou: number
  centerStartedAt: number | null
  dwellStartedAt: number | null
  folderPreviewTargetId: string | null
  lastEvasionSignature: string | null
  lastEvasionTriggerPointer: { x: number; y: number } | null
  lastEvasionAt: number | null
  initialCenters: Record<string, { x: number; y: number }>
}

export interface DragHit {
  targetId: string | null
  zone: HoverZone
  globalSlotIndex: number
}

export interface OuterOverlapHit {
  targetId: string
  targetIndex: number
  targetRect: DOMRect
  overlapRect: DOMRect
  iou: number
  intersectionArea: number
  centerManhattanDistance: number
  zone: HoverZone
  /** A non-near edge may reorder even when its overlap would allow a folder. */
  reorderOnly?: boolean
  /** Approaching the near side of a mergeable icon must not start a reorder. */
  reorderBlocked?: boolean
}

export interface PendingDrag {
  context: DragContext
  sourceFolderId: string | null
  activateOnMove?: boolean
  pointerId: number
  itemId: string
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  dragOutOrigin?: DragOutOrigin
}

export interface FolderDropFlight {
  id: number
  icon: DesktopIcon
  startX: number
  startY: number
  startSize: number
  endX: number
  endY: number
  endSize: number
  animate: boolean
}

export interface MultiDropFlightItem {
  id: string
  item: GridItem
  startLeft: number
  startTop: number
  endLeft: number
  endTop: number
  width: number
  height: number
  startScale: number
  endScale: number
  animate: boolean
  zIndex: number
}

export interface DropImpactEvent {
  sequence: number
  itemId: string
  targetId: string
}
