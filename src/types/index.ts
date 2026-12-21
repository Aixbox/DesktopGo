import type { IconColorId } from '../lib/iconColors'
import type { TextIconColor } from '../lib/textIconColor'

export interface DesktopIcon {
  id: string
  name: string
  path: string
  /** Local launchpad action. Never a filesystem or Shell entry. */
  hiddenEntry?: boolean
  /** Windows 文件操作的真实入口；文档使用源文件，程序使用快捷方式。 */
  shell_path?: string
  drag_out_kind?: 'file' | 'shortcut' | null
  target_path: string
  /** 此快捷方式本身是图标库入口，不是应用创建的托管包装。 */
  is_direct_shortcut?: boolean
  launch_arguments?: string
  working_directory?: string
  custom_icon_path?: string
  /** Display-only image source: revisioned local thumbnail URL or inline data URI. */
  icon_base64: string
  icon_source?: 'target' | 'custom' | 'text'
  icon_color?: IconColorId
  icon_text?: string
  icon_text_color?: TextIconColor | ''
  item_type: 'shortcut' | 'folder' | 'file' | 'executable' | 'special' | 'website'
  /** 图标来源：new = 应用内"新建"创建；import = 导入（拖入/添加对话框）。 */
  origin: 'new' | 'import'
}

export interface IconManagerItem extends DesktopIcon {
  hidden: boolean
}

export interface InvalidIconEntry {
  id: string
  name: string
  path: string
  target_path: string
  reason: 'entry_missing' | 'target_unresolved' | 'target_missing'
  hidden: boolean
}

export interface IconMutationTarget {
  id: string
}

export type IconSize = 'large' | 'medium' | 'small'
export type TitleLineCount = 'one' | 'two'
export type LaunchpadGridViewMode = 'paged' | 'scroll'
export type IconContextMenuMode = 'custom' | 'system'

export const ICON_CORNER_RADIUS_MIN = 0
export const ICON_CORNER_RADIUS_MAX = 50
export const DEFAULT_ICON_CORNER_RADIUS = 25
export const ICON_OPACITY_MIN = 30
export const ICON_OPACITY_MAX = 100
export const DEFAULT_ICON_OPACITY = 100

export const ICON_SIZE_CONFIG = {
  large: { logicalSize: 72, columnWidth: 100, imgSize: 72, containerWidth: 100 },
  medium: { logicalSize: 48, columnWidth: 76, imgSize: 48, containerWidth: 76 },
  small: { logicalSize: 32, columnWidth: 60, imgSize: 32, containerWidth: 60 },
} as const

export const ICON_GRID_LAYOUT_ROW_HEIGHT = {
  large: 130,
  medium: 112,
  small: 96,
} as const
export const ICON_GRID_TILE_PADDING_Y = 4
export const ICON_GRID_TITLE_GAP = 4
// 给 g、p、q、y 等下行字母留出裁剪余量。
export const ICON_GRID_TITLE_LINE_HEIGHT = 15
export const ICON_GRID_TITLE_MAX_LINES = 2
export const ICON_GRID_TITLE_HEIGHT = ICON_GRID_TITLE_LINE_HEIGHT * ICON_GRID_TITLE_MAX_LINES

export const getIconGridTitleHeight = (titleLineCount: TitleLineCount): number =>
  titleLineCount === 'one' ? ICON_GRID_TITLE_LINE_HEIGHT : ICON_GRID_TITLE_HEIGHT

export const getIconGridTitleTop = (footprintHeight: number, lineCount: TitleLineCount): number =>
  footprintHeight - ICON_GRID_TILE_PADDING_Y - getIconGridTitleHeight(lineCount)

export const getIconGridTitleMetrics = (titleLineCount: TitleLineCount) => ({
  singleLine: titleLineCount === 'one',
  height: getIconGridTitleHeight(titleLineCount),
  lineHeight: ICON_GRID_TITLE_LINE_HEIGHT,
  lineClamp: titleLineCount === 'one' ? 1 : ICON_GRID_TITLE_MAX_LINES,
})

export const getIconGridLayoutRowHeight = (iconSize: IconSize): number =>
  ICON_GRID_LAYOUT_ROW_HEIGHT[iconSize]

export const getIconGridRowHeight = (
  iconSize: IconSize,
  titleLineCount: TitleLineCount = 'two'
): number => {
  const { columnWidth, imgSize } = ICON_SIZE_CONFIG[iconSize]
  const titleHeight = getIconGridTitleHeight(titleLineCount)
  // Fit both a full-size 1x1 artwork and a square 2x2 surface plus its title.
  return Math.max(
    imgSize + ICON_GRID_TILE_PADDING_Y * 2 + ICON_GRID_TITLE_GAP + titleHeight,
    columnWidth + Math.ceil((titleHeight + ICON_GRID_TITLE_GAP) / 2)
  )
}

export type WindowMode = 'fullscreen' | 'large' | 'medium'

export type WindowStyle = 'default'

export type LaunchpadOpenFocusTarget = 'search' | 'launchpad'

export const WINDOW_SIZE_CONFIG: Record<
  Exclude<WindowMode, 'fullscreen'>,
  { width: number; height: number }
> = {
  large: { width: 1600, height: 900 },
  medium: { width: 1280, height: 720 },
}

export type ThemeMode = 'system' | 'dark' | 'light'

export type IconManagerViewMode = 'list' | 'grid'

export type AppLanguage = 'zh' | 'en'
