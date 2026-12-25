import { LazyStore } from '@tauri-apps/plugin-store'
import { storePath } from './storePath'
import type {
  AppLanguage,
  IconManagerViewMode,
  IconContextMenuMode,
  IconSize,
  LaunchpadGridViewMode,
  LaunchpadOpenFocusTarget,
  ThemeMode,
  TitleLineCount,
  WindowMode,
  WindowStyle,
} from '@/types'
import {
  DEFAULT_ICON_CORNER_RADIUS,
  DEFAULT_ICON_OPACITY,
  ICON_CORNER_RADIUS_MAX,
  ICON_CORNER_RADIUS_MIN,
  ICON_OPACITY_MAX,
  ICON_OPACITY_MIN,
} from '../types/index'
import { isIconManagerViewMode } from './iconManager'
import { isHiddenEntryAppearance, type HiddenEntryAppearance } from './hiddenEntryAppearance'
import {
  DEFAULT_FOLDER_MATERIAL,
  isFolderMaterial,
  type FolderMaterial,
} from './folderMaterialPolicy'
import {
  DEFAULT_BUILTIN_WALLPAPER_IMAGE,
  DEFAULT_BUILTIN_WALLPAPER_SOURCE,
} from './builtinWallpapers'
import {
  DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET,
  isLaunchpadOpenFocusTarget,
} from './launchpadOpenFocus'
import {
  DEFAULT_BACKGROUND_BLUR,
  DEFAULT_BACKGROUND_OVERLAY,
  DEFAULT_FOREGROUND_TONE,
  DEFAULT_THEME_ACCENT_COLOR,
  isBackgroundBlur,
  isBackgroundOverlay,
  isForegroundTone,
  isLaunchpadBackgroundImage,
  normalizeThemeAccentColor,
  type ForegroundTone,
} from './appearancePolicy'

export const DEFAULT_LAUNCHPAD_SHORTCUT =
  globalThis.window?.__DESKTOPGO_DEFAULTS__?.shortcut ?? 'Ctrl+Space'
export const DEFAULT_SEARCH_SHORTCUT =
  globalThis.window?.__DESKTOPGO_DEFAULTS__?.searchShortcut ?? 'Ctrl+Ctrl'

type SettingKey =
  | 'onboardingPending'
  | 'iconSize'
  | 'iconCornerRadius'
  | 'iconOpacity'
  | 'windowMode'
  | 'titleLineCount'
  | 'launchpadGridViewMode'
  | 'themeMode'
  | 'themeAccentColor'
  | 'folderMaterial'
  | 'launchpadBackgroundImage'
  | 'launchpadBackgroundOverlay'
  | 'launchpadBackgroundBlur'
  | 'launchpadBackgroundSource'
  | 'launchpadLabelTone'
  | 'selectedForegroundTone'
  | 'autoExtractThemeColor'
  | 'windowStyle'
  | 'language'
  | 'dockEnabled'
  | 'drawerModeEnabled'
  | 'windowPersistent'
  | 'desktopTileEnabled'
  | 'launchOnStartup'
  | 'launchpadShortcut'
  | 'searchShortcut'
  | 'launchpadOpenFocusTarget'
  | 'fileDialogSearchEnabled'
  | 'iconManagerViewMode'
  | 'showHiddenIconsEntry'
  | 'hiddenIconsEntryAppearance'
  | 'iconContextMenuMode'
  | 'deleteIconSourceFile'
  | 'createFileTargetDir'
  | 'deleteNewFileSource'
  | 'moveDroppedFiles'
  | 'hideOnIconDragOut'
  | 'importedFilesDirectory'
type ExtendedSettingKey = SettingKey

export type SettingValueMap = {
  onboardingPending: boolean
  iconSize: IconSize
  iconCornerRadius: number
  iconOpacity: number
  windowMode: WindowMode
  titleLineCount: TitleLineCount
  launchpadGridViewMode: LaunchpadGridViewMode
  themeMode: ThemeMode
  themeAccentColor: string
  folderMaterial: FolderMaterial
  launchpadBackgroundImage: string
  launchpadBackgroundOverlay: number
  launchpadBackgroundBlur: number
  /** 壁纸来源标识：`builtin:<id>` / `bing:<id>` / `custom` / 空。 */
  launchpadBackgroundSource: string
  /** 自定义壁纸上图标标题的颜色调。 */
  launchpadLabelTone: ForegroundTone
  /** 选中态控件前景色调，仅在设置主题色后生效。 */
  selectedForegroundTone: ForegroundTone
  autoExtractThemeColor: boolean
  windowStyle: WindowStyle
  language: AppLanguage
  dockEnabled: boolean
  drawerModeEnabled: boolean
  windowPersistent: boolean
  desktopTileEnabled: boolean
  launchOnStartup: boolean
  launchpadShortcut: string
  searchShortcut: string
  launchpadOpenFocusTarget: LaunchpadOpenFocusTarget
  fileDialogSearchEnabled: boolean
  iconManagerViewMode: IconManagerViewMode
  showHiddenIconsEntry: boolean
  hiddenIconsEntryAppearance: HiddenEntryAppearance
  iconContextMenuMode: IconContextMenuMode
  deleteIconSourceFile: boolean
  createFileTargetDir: string
  deleteNewFileSource: boolean
  moveDroppedFiles: boolean
  hideOnIconDragOut: boolean
  importedFilesDirectory: string
}

const SETTINGS_STORE_VERSION = 20
const SETTINGS_VERSION_KEY = 'settingsVersion'
const MANAGED_SETTING_KEYS: ExtendedSettingKey[] = [
  'onboardingPending',
  'iconSize',
  'iconCornerRadius',
  'iconOpacity',
  'windowMode',
  'titleLineCount',
  'launchpadGridViewMode',
  'themeMode',
  'themeAccentColor',
  'folderMaterial',
  'launchpadBackgroundImage',
  'launchpadBackgroundOverlay',
  'launchpadBackgroundBlur',
  'launchpadBackgroundSource',
  'launchpadLabelTone',
  'selectedForegroundTone',
  'autoExtractThemeColor',
  'windowStyle',
  'language',
  'dockEnabled',
  'drawerModeEnabled',
  'windowPersistent',
  'desktopTileEnabled',
  'launchOnStartup',
  'launchpadShortcut',
  'searchShortcut',
  'launchpadOpenFocusTarget',
  'fileDialogSearchEnabled',
  'iconManagerViewMode',
  'showHiddenIconsEntry',
  'hiddenIconsEntryAppearance',
  'iconContextMenuMode',
  'deleteIconSourceFile',
  'createFileTargetDir',
  'deleteNewFileSource',
  'moveDroppedFiles',
  'hideOnIconDragOut',
  'importedFilesDirectory',
]

const DEFAULT_SETTINGS: SettingValueMap = {
  onboardingPending: false,
  iconSize: 'medium',
  iconCornerRadius: DEFAULT_ICON_CORNER_RADIUS,
  iconOpacity: DEFAULT_ICON_OPACITY,
  windowMode: 'medium',
  titleLineCount: 'two',
  launchpadGridViewMode: 'paged',
  themeMode: 'system',
  themeAccentColor: DEFAULT_THEME_ACCENT_COLOR,
  folderMaterial: DEFAULT_FOLDER_MATERIAL,
  launchpadBackgroundImage: DEFAULT_BUILTIN_WALLPAPER_IMAGE,
  launchpadBackgroundOverlay: DEFAULT_BACKGROUND_OVERLAY,
  launchpadBackgroundBlur: DEFAULT_BACKGROUND_BLUR,
  launchpadBackgroundSource: DEFAULT_BUILTIN_WALLPAPER_SOURCE,
  launchpadLabelTone: DEFAULT_FOREGROUND_TONE,
  selectedForegroundTone: DEFAULT_FOREGROUND_TONE,
  autoExtractThemeColor: true,
  windowStyle: 'default',
  language: 'zh',
  dockEnabled: true,
  drawerModeEnabled: true,
  windowPersistent: true,
  desktopTileEnabled: false,
  launchOnStartup: true,
  launchpadShortcut: DEFAULT_LAUNCHPAD_SHORTCUT,
  searchShortcut: DEFAULT_SEARCH_SHORTCUT,
  launchpadOpenFocusTarget: DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET,
  fileDialogSearchEnabled: false,
  iconManagerViewMode: 'list',
  showHiddenIconsEntry: false,
  hiddenIconsEntryAppearance: {},
  iconContextMenuMode: 'custom',
  deleteIconSourceFile: false,
  createFileTargetDir: '',
  deleteNewFileSource: true,
  moveDroppedFiles: false,
  hideOnIconDragOut: false,
  importedFilesDirectory: '',
}

const store = new LazyStore(storePath('settings.json'))
const managedStoreKeys = new Set<string>([...MANAGED_SETTING_KEYS, SETTINGS_VERSION_KEY])
let storeReadyPromise: Promise<void> | null = null

const isIconSize = (value: unknown): value is IconSize =>
  value === 'large' || value === 'medium' || value === 'small'

const isIconCornerRadius = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= ICON_CORNER_RADIUS_MIN &&
  value <= ICON_CORNER_RADIUS_MAX

const isIconOpacity = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= ICON_OPACITY_MIN &&
  value <= ICON_OPACITY_MAX

const isWindowMode = (value: unknown): value is WindowMode =>
  value === 'fullscreen' || value === 'large' || value === 'medium'

const isTitleLineCount = (value: unknown): value is TitleLineCount =>
  value === 'one' || value === 'two'

const isLaunchpadGridViewMode = (value: unknown): value is LaunchpadGridViewMode =>
  value === 'paged' || value === 'scroll'

const isThemeMode = (value: unknown): value is ThemeMode =>
  value === 'system' || value === 'dark' || value === 'light'

const isThemeAccentColor = (value: unknown): value is string =>
  typeof value === 'string' && (value === '' || normalizeThemeAccentColor(value) !== null)

const isSavedLaunchpadBackgroundImage = (value: unknown): value is string =>
  typeof value === 'string' && (value === '' || isLaunchpadBackgroundImage(value))

const isAutoExtractThemeColor = (value: unknown): value is boolean => typeof value === 'boolean'

const isWindowStyle = (value: unknown): value is WindowStyle => value === 'default'

const isAppLanguage = (value: unknown): value is AppLanguage => value === 'zh' || value === 'en'

const isDockEnabled = (value: unknown): value is boolean => typeof value === 'boolean'
const isWindowPersistent = (value: unknown): value is boolean => typeof value === 'boolean'
const isDesktopTileEnabled = (value: unknown): value is boolean => typeof value === 'boolean'
const isLaunchOnStartup = (value: unknown): value is boolean => typeof value === 'boolean'
const isIconContextMenuMode = (value: unknown): value is IconContextMenuMode =>
  value === 'custom' || value === 'system'

const isShortcut = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const isLaunchpadOpenFocus = (value: unknown): value is LaunchpadOpenFocusTarget =>
  isLaunchpadOpenFocusTarget(value)

const validators: {
  [K in ExtendedSettingKey]: (value: unknown) => value is SettingValueMap[K]
} = {
  onboardingPending: (value): value is boolean => typeof value === 'boolean',
  iconSize: isIconSize,
  iconCornerRadius: isIconCornerRadius,
  iconOpacity: isIconOpacity,
  windowMode: isWindowMode,
  titleLineCount: isTitleLineCount,
  launchpadGridViewMode: isLaunchpadGridViewMode,
  themeMode: isThemeMode,
  themeAccentColor: isThemeAccentColor,
  folderMaterial: isFolderMaterial,
  launchpadBackgroundImage: isSavedLaunchpadBackgroundImage,
  launchpadBackgroundOverlay: isBackgroundOverlay,
  launchpadBackgroundBlur: isBackgroundBlur,
  launchpadBackgroundSource: (value): value is string => typeof value === 'string',
  launchpadLabelTone: isForegroundTone,
  selectedForegroundTone: isForegroundTone,
  autoExtractThemeColor: isAutoExtractThemeColor,
  windowStyle: isWindowStyle,
  language: isAppLanguage,
  dockEnabled: isDockEnabled,
  drawerModeEnabled: (value): value is boolean => typeof value === 'boolean',
  windowPersistent: isWindowPersistent,
  desktopTileEnabled: isDesktopTileEnabled,
  launchOnStartup: isLaunchOnStartup,
  launchpadShortcut: isShortcut,
  searchShortcut: isShortcut,
  launchpadOpenFocusTarget: isLaunchpadOpenFocus,
  fileDialogSearchEnabled: (value): value is boolean => typeof value === 'boolean',
  iconManagerViewMode: isIconManagerViewMode,
  showHiddenIconsEntry: (value): value is boolean => typeof value === 'boolean',
  hiddenIconsEntryAppearance: isHiddenEntryAppearance,
  iconContextMenuMode: isIconContextMenuMode,
  deleteIconSourceFile: (value): value is boolean => typeof value === 'boolean',
  createFileTargetDir: (value): value is string => typeof value === 'string',
  deleteNewFileSource: (value): value is boolean => typeof value === 'boolean',
  moveDroppedFiles: (value): value is boolean => typeof value === 'boolean',
  hideOnIconDragOut: (value): value is boolean => typeof value === 'boolean',
  importedFilesDirectory: (value): value is string => typeof value === 'string',
}

async function migrateStore(): Promise<void> {
  const version = await store.get<unknown>(SETTINGS_VERSION_KEY)
  const numericVersion = typeof version === 'number' ? version : 0
  const keys = await store.keys()

  // Rust 会先写入安装语言和两个规范化后的快捷键。补齐默认值之前识别新配置，
  // 让托盘设置窗口先启动、后台预热和中途退出都能保留待引导状态。
  if (keys.every(key => ['language', 'launchpadShortcut', 'searchShortcut'].includes(key))) {
    await store.set('onboardingPending', true)
  }

  for (const key of MANAGED_SETTING_KEYS) {
    const value = await store.get<unknown>(key)
    if (!validators[key](value)) {
      await store.set(key, DEFAULT_SETTINGS[key])
    }
  }

  if (numericVersion < 8) {
    // 该设置尚未正式发布前，早期本地环境可能已经把旧默认值 search 写入本地。
    // 这里做一次性迁移，确保发布版默认行为切到“直接打开”。
    await store.set('launchpadOpenFocusTarget', DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET)
  }

  if (version !== SETTINGS_STORE_VERSION) {
    await store.set(SETTINGS_VERSION_KEY, SETTINGS_STORE_VERSION)
  }

  for (const key of keys) {
    if (!managedStoreKeys.has(key)) {
      await store.delete(key)
    }
  }
}

async function ensureStoreReady(): Promise<void> {
  if (!storeReadyPromise) {
    storeReadyPromise = migrateStore().catch(error => {
      storeReadyPromise = null
      throw error
    })
  }
  await storeReadyPromise
}

/** Read an existing preference without migrations, repairs or default substitution. */
export async function peekSetting<K extends ExtendedSettingKey>(
  key: K
): Promise<SettingValueMap[K] | null> {
  const value = await store.get<unknown>(key)
  return validators[key](value) ? value : null
}

/** Host-only conditional write. Do not initialize unrelated settings during a plan. */
export async function replaceSetting<K extends ExtendedSettingKey>(
  key: K,
  expected: SettingValueMap[K],
  next: SettingValueMap[K],
  guard: () => void
) {
  if (!validators[key](next) || (await peekSetting(key)) !== expected) throw new Error('conflict')
  guard()
  await store.set(key, next)
  await store.save()
}

export async function getSetting<K extends ExtendedSettingKey>(
  key: K
): Promise<SettingValueMap[K]> {
  await ensureStoreReady()
  const value = await store.get<unknown>(key)
  return validators[key](value) ? value : DEFAULT_SETTINGS[key]
}

export async function setSetting<K extends ExtendedSettingKey>(
  key: K,
  value: SettingValueMap[K]
): Promise<void> {
  await ensureStoreReady()
  await store.set(key, value)
}

export async function saveSettings(): Promise<void> {
  await ensureStoreReady()
  await store.save()
}

export async function onSettingChange<K extends ExtendedSettingKey>(
  key: K,
  listener: (value: SettingValueMap[K]) => void
): Promise<() => void> {
  await ensureStoreReady()
  return store.onKeyChange<unknown>(key, value => {
    listener(validators[key](value) ? value : DEFAULT_SETTINGS[key])
  })
}
