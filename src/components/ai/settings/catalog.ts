import { SETTINGS_SEARCH_CATALOG } from '../../settings/settingsSearchCatalog'
import type { PublicSettings, SettingKey, SettingValueMap } from '../contracts/index'
import {
  DEFAULT_ICON_CORNER_RADIUS,
  DEFAULT_ICON_OPACITY,
  ICON_CORNER_RADIUS_MAX,
  ICON_CORNER_RADIUS_MIN,
  ICON_OPACITY_MAX,
  ICON_OPACITY_MIN,
} from '../../../types/index'
import { DEFAULT_FOLDER_MATERIAL } from '../../../lib/folderMaterialPolicy'
import { DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET } from '../../../lib/launchpadOpenFocus'
import { DEFAULT_BUILTIN_WALLPAPER_SOURCE } from '../../../lib/builtinWallpapers'
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_OVERLAY_MAX,
  BACKGROUND_OVERLAY_MIN,
  DEFAULT_BACKGROUND_BLUR,
  DEFAULT_BACKGROUND_OVERLAY,
  DEFAULT_FOREGROUND_TONE,
  DEFAULT_THEME_ACCENT_COLOR,
} from '../../../lib/appearancePolicy'

// Do not initialize the settings store: even getSetting may migrate and save it.
export const settingDefaults: PublicSettings = {
  iconSize: 'medium',
  iconCornerRadius: DEFAULT_ICON_CORNER_RADIUS,
  iconOpacity: DEFAULT_ICON_OPACITY,
  titleLineCount: 'two',
  themeMode: 'system',
  themeAccentColor: DEFAULT_THEME_ACCENT_COLOR,
  folderMaterial: DEFAULT_FOLDER_MATERIAL,
  selectedForegroundTone: DEFAULT_FOREGROUND_TONE,
  autoExtractThemeColor: true,
  launchpadBackgroundImage: { resourceId: DEFAULT_BUILTIN_WALLPAPER_SOURCE },
  launchpadBackgroundSource: DEFAULT_BUILTIN_WALLPAPER_SOURCE,
  launchpadBackgroundOverlay: DEFAULT_BACKGROUND_OVERLAY,
  launchpadBackgroundBlur: DEFAULT_BACKGROUND_BLUR,
  launchpadLabelTone: DEFAULT_FOREGROUND_TONE,
  launchpadGridViewMode: 'paged',
  dockEnabled: true,
  drawerModeEnabled: true,
  windowMode: 'medium',
  windowStyle: 'default',
  windowPersistent: true,
  desktopTileEnabled: false,
  language: 'zh',
  launchpadOpenFocusTarget: DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET,
  iconManagerViewMode: 'list',
  iconContextMenuMode: 'custom',
  hideOnIconDragOut: false,
  launchpadShortcut: globalThis.window?.__DESKTOPGO_DEFAULTS__?.shortcut ?? 'Ctrl+Space',
  searchShortcut: globalThis.window?.__DESKTOPGO_DEFAULTS__?.searchShortcut ?? 'Ctrl+Ctrl',
  launchOnStartup: true,
  fileDialogSearchEnabled: false,
  showHiddenIconsEntry: false,
  hiddenIconsEntryAppearance: {},
  deleteIconSourceFile: false,
  deleteNewFileSource: true,
  moveDroppedFiles: false,
  createFileTargetDir: { configured: false },
  importedFilesDirectory: { configured: false },
}
export const categories = {
  icons: ['图标与标题', 'Icons and titles'],
  theme: ['主题与材质', 'Theme and material'],
  wallpaper: ['壁纸', 'Wallpaper'],
  grid: ['网格与固定栏', 'Grid and Dock'],
  window: ['窗口', 'Window'],
  interaction: ['交互', 'Interaction'],
  system: ['系统集成', 'System integration'],
  hidden: ['隐藏入口', 'Hidden entry'],
  files: ['文件行为', 'File behavior'],
  internal: ['内部流程', 'Setup'],
} as const
export type Category = keyof typeof categories
export type CatalogKey = keyof SettingValueMap
const range = (min: number, max: number) => ({ min, max, step: 1 })
const toggle = [false, true] as const
const tone = ['white', 'black'] as const
type Rule =
  | readonly (string | boolean)[]
  | ReturnType<typeof range>
  | 'color'
  | 'shortcut'
  | 'resource'
  | 'source'
  | 'personal'
  | 'directory'
  | 'guide'
type Row = [Category, string, Rule, string, string, ...string[]]
// Search IDs belong to the existing UI; an empty ID links to the section, not an invented control.
export const catalog: Record<CatalogKey, Row> = {
  iconSize: [
    'icons',
    'icon-size',
    ['small', 'medium', 'large'],
    '调整图标大小并重新测量网格',
    'Resize icons and remeasure the grid',
    '图标小一点',
    '图标大一点',
    '图标缩小',
    '图标放大',
    'icons smaller',
    'icons larger',
    '缩小图标',
    '放大图标',
    '图标尺寸',
    'smaller icons',
  ],
  iconCornerRadius: [
    'icons',
    'icon-corner-radius',
    range(ICON_CORNER_RADIUS_MIN, ICON_CORNER_RADIUS_MAX),
    '控制图标边角弧度',
    'Round icon corners',
  ],
  iconOpacity: [
    'icons',
    'icon-opacity',
    range(ICON_OPACITY_MIN, ICON_OPACITY_MAX),
    '调整图标可见程度',
    'Adjust icon visibility',
  ],
  titleLineCount: [
    'icons',
    'title-lines',
    ['one', 'two'],
    '限制图标名称显示行数',
    'Limit title wrapping',
  ],
  themeMode: [
    'theme',
    'theme-mode',
    ['system', 'light', 'dark'],
    '跟随系统或指定明暗模式',
    'Follow the system or choose light or dark',
  ],
  themeAccentColor: [
    'theme',
    'accent-color',
    'color',
    '设置控件强调色，换壁纸时自动取色可能覆盖它',
    'Set the accent; wallpaper extraction can replace it',
    '强调色',
  ],
  folderMaterial: [
    'theme',
    'folder-material',
    ['glass', 'coloros'],
    '切换启动台和文件夹材质',
    'Change launchpad and folder surfaces',
    '文件夹材质',
  ],
  selectedForegroundTone: [
    'theme',
    'selected-foreground-tone',
    tone,
    '设置主题色上选中控件的前景色',
    'Set selected controls’ foreground on the accent',
  ],
  autoExtractThemeColor: [
    'theme',
    'auto-extract-accent',
    toggle,
    '换壁纸时从图片提取主题色',
    'Pick an accent when changing wallpaper',
    '自动取色',
  ],
  launchpadBackgroundImage: [
    'wallpaper',
    'custom-background',
    'resource',
    '使用已授权的本地壁纸引用',
    'Choose an authorized local wallpaper reference',
    '背景图片',
  ],
  launchpadBackgroundSource: [
    'wallpaper',
    'custom-background',
    'source',
    '来源须与已授权图片一致',
    'Match the source to its authorized image',
    '壁纸来源',
  ],
  launchpadBackgroundOverlay: [
    'wallpaper',
    'background-overlay',
    range(BACKGROUND_OVERLAY_MIN, BACKGROUND_OVERLAY_MAX),
    '调整壁纸遮罩浓度',
    'Adjust wallpaper overlay strength',
  ],
  launchpadBackgroundBlur: [
    'wallpaper',
    'background-blur',
    range(BACKGROUND_BLUR_MIN, BACKGROUND_BLUR_MAX),
    '柔化壁纸细节',
    'Soften wallpaper details',
  ],
  launchpadLabelTone: [
    'wallpaper',
    'label-tone',
    tone,
    '调整壁纸上标题的对比度',
    'Set title contrast against the wallpaper',
  ],
  launchpadGridViewMode: [
    'grid',
    '',
    ['paged', 'scroll'],
    '切换独立布局，重新测量目标网格',
    'Switch layouts and measure the destination grid',
    '侧栏',
    '分页',
    '滚动',
    'sidebar',
  ],
  dockEnabled: [
    'grid',
    'dock-enabled',
    toggle,
    '显示或隐藏固定栏，不删除固定项',
    'Show or hide the Dock without removing pins',
    '固定栏',
  ],
  drawerModeEnabled: [
    'grid',
    'drawer-mode',
    toggle,
    '切换全部图标的字母索引入口',
    'Toggle the alphabetical app drawer',
  ],
  windowMode: [
    'window',
    'window-mode',
    ['medium', 'large', 'fullscreen'],
    '改变主窗口大小，可能重新打开窗口并重算布局',
    'Resize the main window; may reopen it and reflow icons',
  ],
  windowStyle: [
    'window',
    '',
    ['default'],
    '当前仅支持默认样式',
    'Only the default style is supported',
  ],
  windowPersistent: [
    'window',
    'window-persistent',
    toggle,
    '点击窗口外部时保持显示',
    'Keep the window open on outside clicks',
  ],
  desktopTileEnabled: [
    'window',
    'desktop-tile',
    toggle,
    '贴到桌面层并从 Alt+Tab 隐藏',
    'Pin to the desktop and omit from Alt+Tab',
  ],
  language: [
    'interaction',
    'language',
    ['zh', 'en'],
    '切换应用界面语言',
    'Change the interface language',
  ],
  launchpadOpenFocusTarget: [
    'interaction',
    'launchpad-open-focus',
    ['launchpad', 'search'],
    '下次打开时聚焦启动台或搜索框',
    'Choose focus on next open',
  ],
  iconManagerViewMode: [
    'interaction',
    '',
    ['list', 'grid'],
    '切换图标管理列表或网格',
    'Switch the icon manager between list and grid',
  ],
  iconContextMenuMode: [
    'interaction',
    '',
    ['custom', 'system'],
    '切换图标右键菜单',
    'Choose a custom or system context menu',
    '右键菜单',
  ],
  hideOnIconDragOut: [
    'interaction',
    'hide-on-icon-drag-out',
    toggle,
    '拖出图标时隐藏主窗口',
    'Hide the window on drag out',
  ],
  launchpadShortcut: [
    'system',
    'launchpad-shortcut',
    'shortcut',
    '注册全局启动台快捷键，需检查占用',
    'Register a global launchpad shortcut; check availability',
  ],
  searchShortcut: [
    'system',
    'search-shortcut',
    'shortcut',
    '注册独立搜索快捷键，支持双击 Ctrl',
    'Register a search shortcut; double Ctrl is supported',
  ],
  launchOnStartup: [
    'system',
    'launch-on-startup',
    toggle,
    '更改 Windows 登录启动项',
    'Change Windows sign-in startup',
  ],
  fileDialogSearchEnabled: [
    'system',
    'file-dialog-search',
    toggle,
    '为受支持的文件对话框启用伴随搜索',
    'Attach search to supported file dialogs',
  ],
  showHiddenIconsEntry: [
    'hidden',
    'hidden-icons',
    toggle,
    '仅显示入口，查看隐藏内容仍需验证',
    'Only show the entry; hidden content still requires verification',
  ],
  hiddenIconsEntryAppearance: [
    'hidden',
    'hidden-icons',
    'personal',
    '本人编辑入口外观，不读取隐藏内容或自定义图片',
    'Edit the entry in person; no hidden contents or images are read',
    '隐藏入口外观',
  ],
  deleteIconSourceFile: [
    'files',
    'delete-source-files',
    toggle,
    '删除图标时可能同时删除源文件，须本人确认',
    'Removing icons may delete originals; confirm in person',
  ],
  deleteNewFileSource: [
    'files',
    'delete-new-file-source',
    toggle,
    '删除新建项时可能删除实际文件，须本人确认',
    'Removing created items may delete files; confirm in person',
  ],
  moveDroppedFiles: [
    'files',
    'move-dropped-files',
    toggle,
    '拖入可能移动原文件而非复制，须本人确认',
    'Drop may move originals instead of copying; confirm in person',
  ],
  createFileTargetDir: [
    'files',
    'new-file-save-path',
    'directory',
    '请本人选择新建文件的保存目录',
    'Choose the new-file directory in person',
  ],
  importedFilesDirectory: [
    'files',
    'import-folder',
    'directory',
    '请本人选择导入文件的存放目录',
    'Choose the import directory in person',
  ],
  onboardingPending: [
    'internal',
    'reopen-onboarding',
    'guide',
    '通过设置重新打开引导，不读取内部标志',
    'Reopen the guide from Settings; internal flags are private',
  ],
}
export const catalogKeys = Object.keys(catalog) as CatalogKey[]
export const settingKeys = catalogKeys.filter(
  (key): key is SettingKey => key !== 'onboardingPending'
)
export const gridKeys = [
  'launchpadGridViewMode',
  'windowMode',
  'windowStyle',
  'windowPersistent',
  'desktopTileEnabled',
  'dockEnabled',
  'drawerModeEnabled',
  'iconSize',
  'titleLineCount',
  'showHiddenIconsEntry',
] as const
export const dependencies: Partial<Record<SettingKey, SettingKey[]>> = {
  launchpadBackgroundImage: ['launchpadBackgroundSource', 'autoExtractThemeColor'],
  launchpadBackgroundSource: ['launchpadBackgroundImage'],
  themeAccentColor: ['autoExtractThemeColor'],
  selectedForegroundTone: ['themeAccentColor'],
  launchpadLabelTone: ['launchpadBackgroundImage'],
  launchpadBackgroundBlur: ['launchpadBackgroundImage'],
  launchpadBackgroundOverlay: ['launchpadBackgroundImage'],
  windowMode: ['windowStyle', 'desktopTileEnabled'],
  desktopTileEnabled: ['windowPersistent'],
  dockEnabled: ['launchpadGridViewMode'],
  drawerModeEnabled: ['launchpadGridViewMode'],
  launchpadShortcut: ['searchShortcut'],
  searchShortcut: ['launchpadShortcut'],
  hiddenIconsEntryAppearance: ['showHiddenIconsEntry'],
}
const fallback: Partial<Record<CatalogKey, [string, string]>> = {
  windowStyle: ['窗口样式', 'Window style'],
  iconManagerViewMode: ['图标管理视图', 'Icon manager view'],
  iconContextMenuMode: ['图标菜单', 'Icon menu'],
  launchpadGridViewMode: ['网格模式', 'Grid mode'],
  launchpadBackgroundSource: ['壁纸来源', 'Wallpaper source'],
  hiddenIconsEntryAppearance: ['隐藏入口外观', 'Hidden entry appearance'],
  showHiddenIconsEntry: ['显示隐藏图标入口', 'Show hidden entry'],
}
export function describeSetting(key: CatalogKey) {
  const [category, id, range, zh, en, ...extra] = catalog[key]
  const section = id
    ? SETTINGS_SEARCH_CATALOG.find(s => s.settings.some(item => item.id === id))
    : undefined
  const item = section?.settings.find(i => i.id === id)
  const [name, englishName] = fallback[key] ?? [item!.label, item!.englishLabel]
  const manual = category === 'files' || range === 'personal' || range === 'guide'
  const isolated = category === 'system' || category === 'hidden' || category === 'window'
  const risk = category === 'files' ? 'L4' : category === 'internal' ? 'L0' : isolated ? 'L3' : 'L2'
  const live = ['icons', 'grid', 'theme', 'wallpaper'].includes(category)
  return {
    key,
    category,
    categoryNames: categories[category],
    name,
    englishName,
    purpose: { zh, en },
    aliases: [...new Set([...extra, ...(item?.keywords ?? [])])],
    range,
    entry: {
      section:
        section?.key ??
        (key === 'iconManagerViewMode'
          ? 'iconManager'
          : key === 'launchpadGridViewMode' || key === 'iconContextMenuMode'
            ? 'launchpad'
            : 'settings'),
      id: id || null,
    },
    dependencies: key === 'onboardingPending' ? [] : (dependencies[key] ?? []),
    risk,
    preview: manual ? 'none' : live ? 'live' : 'description',
    handling: manual
      ? range === 'directory'
        ? 'choose-directory'
        : range === 'guide'
          ? 'open-guide'
          : 'in-person'
      : isolated
        ? 'separate-confirmation'
        : 'plan',
  } as const
}

/** CAP-04 registration inventory, not a claim of successful execution or host wiring. */
export const settingsCoverage = catalogKeys.map(key => {
  const { entry, category, risk, handling, preview, purpose } = describeSetting(key)
  const manual = preview === 'none'
  const capabilities = manual
    ? ['settings.query']
    : ['settings.query', 'settings.validate', 'settings.plan']
  return {
    key,
    entry,
    capabilities,
    desktopGoCli: capabilities,
    authorization: { risk, handling },
    priority: category === 'hidden' || category === 'files' ? 'P1' : 'P0',
    gap: manual || key === 'windowStyle' ? purpose : null,
    tests: category === 'system' ? ['SET-02', 'P0-08'] : ['SET-02', 'P0-07'],
  } as const
})
