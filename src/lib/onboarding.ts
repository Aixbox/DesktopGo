import { invoke } from '@tauri-apps/api/core'
import type { IconSize, LaunchpadGridViewMode, LaunchpadOpenFocusTarget } from '@/types'
import {
  getOriginalAppearance,
  loadAppearanceProfile,
  saveAppearancePreset,
} from './appearancePresetStore'
import { matchesAppearance, type AppearanceProfile } from './appearancePresets'
import { getDesktopTileEnabled, setDesktopTileEnabled } from './desktopTile'
import { getSetting, saveSettings, setSetting } from './settingsStore'

export interface OnboardingPreferences {
  appearance: AppearanceProfile
  launchpadGridViewMode: LaunchpadGridViewMode
  desktopTileEnabled: boolean
  iconSize: IconSize
  dockEnabled: boolean
  moveDroppedFiles: boolean
  importedFilesDirectory: string
  launchpadShortcut: string
  launchOnStartup: boolean
  launchpadOpenFocusTarget: LaunchpadOpenFocusTarget
}

export interface OnboardingState {
  preferences: OnboardingPreferences
  originalAppearance: AppearanceProfile
  defaultDirectory: string
}

export async function readOnboardingState(): Promise<OnboardingState> {
  const [
    appearance,
    launchpadGridViewMode,
    desktopTileEnabled,
    iconSize,
    dockEnabled,
    moveDroppedFiles,
    importedFilesDirectory,
    defaultDirectory,
    launchpadShortcut,
    launchOnStartup,
    launchpadOpenFocusTarget,
  ] = await Promise.all([
    loadAppearanceProfile(),
    getSetting('launchpadGridViewMode'),
    getDesktopTileEnabled().catch(() => getSetting('desktopTileEnabled')),
    getSetting('iconSize'),
    getSetting('dockEnabled'),
    getSetting('moveDroppedFiles'),
    getSetting('importedFilesDirectory'),
    invoke<string>('get_default_imported_files_directory').catch(() => ''),
    getSetting('launchpadShortcut'),
    invoke<boolean>('get_launch_on_startup_enabled').catch(() => getSetting('launchOnStartup')),
    getSetting('launchpadOpenFocusTarget'),
  ])
  return {
    preferences: {
      appearance,
      launchpadGridViewMode,
      desktopTileEnabled,
      iconSize,
      dockEnabled,
      moveDroppedFiles,
      importedFilesDirectory,
      launchpadShortcut,
      launchOnStartup,
      launchpadOpenFocusTarget,
    },
    originalAppearance: await getOriginalAppearance(appearance).catch(() => appearance),
    defaultDirectory,
  }
}

export async function loadOnboarding(): Promise<OnboardingState | null> {
  return (await getSetting('onboardingPending')) ? readOnboardingState() : null
}

const simpleKeys = [
  'launchpadGridViewMode',
  'iconSize',
  'dockEnabled',
  'moveDroppedFiles',
  'launchpadOpenFocusTarget',
] as const

type Undo = () => Promise<unknown>

async function savePreferences(
  initial: OnboardingPreferences,
  draft: OnboardingPreferences,
  undo: Undo[]
) {
  // 设置窗口也可能在运行。仅写入引导里改过的项，用提交前的最新值回滚。
  if (draft.launchpadShortcut !== initial.launchpadShortcut) {
    const previous = await getSetting('launchpadShortcut')
    const shortcut = await invoke<string>('update_launchpad_shortcut', {
      shortcut: draft.launchpadShortcut.trim(),
    })
    undo.push(() => invoke('update_launchpad_shortcut', { shortcut: previous }))
    await setSetting('launchpadShortcut', shortcut)
    undo.push(() => setSetting('launchpadShortcut', previous))
  }
  if (draft.importedFilesDirectory !== initial.importedFilesDirectory) {
    const path = await getSetting('importedFilesDirectory')
    await invoke('set_imported_files_directory', { path: draft.importedFilesDirectory })
    undo.push(() => invoke('set_imported_files_directory', { path }))
  }
  if (draft.launchOnStartup !== initial.launchOnStartup) {
    const enabled = await invoke<boolean>('get_launch_on_startup_enabled')
    if (enabled !== draft.launchOnStartup) {
      // 系统可能在写入注册项后拒绝启用，失败时也要恢复原值。
      undo.push(() => invoke('update_launch_on_startup_enabled', { enabled }))
      await invoke('update_launch_on_startup_enabled', { enabled: draft.launchOnStartup })
    }
  }
  if (!matchesAppearance(initial.appearance, draft.appearance)) {
    const previous = await loadAppearanceProfile()
    await saveAppearancePreset(draft.appearance, previous)
    undo.push(() => saveAppearancePreset(previous, draft.appearance))
  }
  for (const key of simpleKeys) {
    if (initial[key] === draft[key]) continue
    const previous = await getSetting(key)
    await setSetting(key, draft[key])
    undo.push(() => setSetting(key, previous))
  }
}

export async function finishOnboarding(
  initial: OnboardingPreferences,
  draft?: OnboardingPreferences,
  openQuickImport = false
) {
  const undo: Undo[] = []
  try {
    if (draft) await savePreferences(initial, draft, undo)
    if (await getSetting('onboardingPending')) {
      await setSetting('onboardingPending', false)
      undo.push(() => setSetting('onboardingPending', true))
    }
    if (undo.length > 0) await saveSettings()
    // 成功切换会销毁当前 WebView。先持久化设置，交给替换窗口继续快捷导入。
    if (draft && draft.desktopTileEnabled !== initial.desktopTileEnabled) {
      await setDesktopTileEnabled(draft.desktopTileEnabled, openQuickImport)
    }
  } catch (error) {
    // 原生接口和前端共用同一份设置文件，需要依次撤销，最后再写盘。
    for (const restore of undo.reverse()) {
      await restore().catch(reason =>
        console.error('Failed to restore onboarding setting:', reason)
      )
    }
    if (undo.length > 0)
      await saveSettings().catch(reason => console.error('Failed to restore onboarding:', reason))
    throw error
  }
}
