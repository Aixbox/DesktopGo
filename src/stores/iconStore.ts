import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'
import type {
  DesktopIcon,
  IconContextMenuMode,
  InvalidIconEntry,
  IconMutationTarget,
  IconSize,
  LaunchpadGridViewMode,
  TitleLineCount,
  WindowMode,
} from '../types'
import { ICON_SIZE_CONFIG, WINDOW_SIZE_CONFIG } from '../types'
import {
  DEFAULT_ICON_CORNER_RADIUS,
  DEFAULT_ICON_OPACITY,
  ICON_CORNER_RADIUS_MAX,
  ICON_CORNER_RADIUS_MIN,
  ICON_OPACITY_MAX,
  ICON_OPACITY_MIN,
} from '../types'
import { shouldRefreshAfterShellMenuVerb } from '../lib/shellContextMenu'
import { getSetting, setSetting } from '../lib/settingsStore'
import { loadCustomNames, saveCustomNames } from '../lib/customNamesStore'
import { HIDDEN_PATH, hiddenIcons } from '../lib/hiddenIcons'
import { buildIconSelectionKey } from '../lib/iconKey'
import { applyIconDelta, type IconLibraryDelta } from '../lib/iconLibrary'
import { waitForWindowGeometrySync } from '../lib/windowGeometry'

export { buildIconSelectionKey }

let windowModeRequest = 0
let iconSnapshotRevision = 0
let invalidScanRequest = 0
let libraryRevision: string | undefined
let lastValidatedAt = 0
const REVALIDATE_MS = 60_000

type AppLaunchListener = (name: string, request: Promise<void>) => void
const appLaunchListeners = new Set<AppLaunchListener>()

export function subscribeToAppLaunch(listener: AppLaunchListener) {
  appLaunchListeners.add(listener)
  return () => {
    appLaunchListeners.delete(listener)
  }
}

async function openApp(path: string) {
  await invoke('toggle_window')
  try {
    await invoke('launch_app', { path })
  } catch (error) {
    console.error('Failed to launch app:', error)
    await invoke('activate_main_window').catch(() => {})
    throw error
  }
}

const resolveSelectableIconKeySet = (icons: DesktopIcon[]) =>
  new Set(icons.map(icon => buildIconSelectionKey(icon)))

interface IconStore {
  icons: DesktopIcon[]
  invalidIcons: Record<string, InvalidIconEntry>
  loading: boolean
  error: string | null
  iconSize: IconSize
  iconCornerRadius: number
  iconOpacity: number
  windowMode: WindowMode
  windowGeometryPending: boolean
  titleLineCount: TitleLineCount
  launchpadGridViewMode: LaunchpadGridViewMode
  dockEnabled: boolean
  iconContextMenuMode: IconContextMenuMode
  selectionMode: boolean
  selectedIconKeys: string[]
  customNames: Record<string, string>
  renameTriggerPath: string | null
  editRequestedIcon: DesktopIcon | null
  fetchIcons: (mode?: 'ifChanged') => Promise<void>
  scanInvalidIcons: () => Promise<void>
  launchApp: (path: string) => Promise<void>
  setIconSize: (size: IconSize) => void
  setIconCornerRadius: (radius: number) => void
  setIconOpacity: (opacity: number) => void
  setWindowMode: (mode: WindowMode) => void
  setTitleLineCount: (count: TitleLineCount) => void
  setLaunchpadGridViewMode: (mode: LaunchpadGridViewMode) => void
  setDockEnabled: (enabled: boolean) => void
  setIconContextMenuMode: (mode: IconContextMenuMode) => void
  enterSelectionMode: (initialKey?: string) => void
  toggleSelectIcon: (key: string) => void
  unselectIcons: (keys: string[]) => void
  clearSelection: () => void
  hideSelectedIcons: () => Promise<void>
  hideIcon: (icon: DesktopIcon) => Promise<void>
  deleteIcon: (icon: DesktopIcon) => Promise<void>
  deleteSelectedIcons: () => Promise<void>
  showShellContextMenu: (icon: DesktopIcon, revealLabel?: string) => Promise<void>
  applyWindowMode: (mode: WindowMode, preservePosition?: boolean) => Promise<void>
  hydrateSettings: () => Promise<void>
  setCustomName: (path: string, name: string) => void
  clearCustomName: (path: string) => void
  clearRenameTrigger: () => void
  renameIconSource: (icon: DesktopIcon, name: string) => Promise<void>
  requestIconEdit: (icon: DesktopIcon) => void
  clearIconEditRequest: () => void
  setSelectedIconKeys: (keys: string[]) => void
}

export const useIconStore = create<IconStore>((set, get) => ({
  icons: [],
  invalidIcons: {},
  loading: false,
  error: null,
  iconSize: 'medium',
  iconCornerRadius: DEFAULT_ICON_CORNER_RADIUS,
  iconOpacity: DEFAULT_ICON_OPACITY,
  windowMode: 'medium',
  windowGeometryPending: false,
  titleLineCount: 'two',
  launchpadGridViewMode: 'paged',
  dockEnabled: true,
  iconContextMenuMode: 'custom',
  selectionMode: false,
  selectedIconKeys: [],
  customNames: {},
  renameTriggerPath: null,
  editRequestedIcon: null,

  fetchIcons: async mode => {
    const revision = ++iconSnapshotRevision
    const onlyIfChanged = mode === 'ifChanged' && Date.now() - lastValidatedAt < REVALIDATE_MS
    if (get().icons.length === 0 && !libraryRevision) {
      set({ loading: true, error: null })
    }
    try {
      const { iconSize } = get()
      const iconSizeValue = ICON_SIZE_CONFIG[iconSize].logicalSize
      const delta = await invoke<IconLibraryDelta | null>('get_icons', {
        iconSize: iconSizeValue,
        revision: libraryRevision,
        onlyIfChanged,
      })
      if (revision !== iconSnapshotRevision) return
      if (!delta) {
        if (get().error || get().loading) set({ error: null, loading: false })
        return
      }
      const icons = applyIconDelta(get().icons, delta)
      libraryRevision = delta.revision
      if (icons === get().icons && !get().loading && !get().error) {
        void get().scanInvalidIcons()
        return
      }
      const iconKeySet = new Set(icons.map(icon => buildIconSelectionKey(icon)))
      const { selectedIconKeys, selectionMode } = get()
      const nextSelectedKeys = selectedIconKeys.filter(key => iconKeySet.has(key))
      set({
        icons,
        loading: false,
        error: null,
        selectedIconKeys: nextSelectedKeys,
        selectionMode,
      })
      void get().scanInvalidIcons()
    } catch (e) {
      if (revision !== iconSnapshotRevision) return
      libraryRevision = undefined
      set({ error: String(e), loading: false })
    }
  },

  scanInvalidIcons: async () => {
    const request = ++invalidScanRequest
    try {
      const invalidIcons = await invoke<InvalidIconEntry[]>('scan_invalid_icons')
      if (request !== invalidScanRequest) return
      lastValidatedAt = Date.now()
      const previous = get().invalidIcons
      if (
        Object.keys(previous).length === invalidIcons.length &&
        invalidIcons.every(icon => {
          const old = previous[icon.id]
          return (
            old &&
            old.path === icon.path &&
            old.name === icon.name &&
            old.target_path === icon.target_path &&
            old.reason === icon.reason &&
            old.hidden === icon.hidden
          )
        })
      )
        return
      set({ invalidIcons: Object.fromEntries(invalidIcons.map(icon => [icon.id, icon])) })
    } catch (error) {
      console.error('Failed to scan invalid icons:', error)
    }
  },

  launchApp: async (path: string) => {
    if (path === HIDDEN_PATH) {
      await hiddenIcons.request('open')
      return
    }
    const normalizedPath = path.trim().toLocaleLowerCase()
    const invalidIcon = Object.values(get().invalidIcons).some(
      icon => icon.path.trim().toLocaleLowerCase() === normalizedPath
    )
    if (invalidIcon) throw new Error('Cannot open an invalid icon')
    const request = openApp(path)
    if (appLaunchListeners.size) {
      const { icons, customNames } = get()
      const icon = icons.find(item => item.path === path)
      if (icon) {
        const name = customNames[icon.path] ?? icon.name
        appLaunchListeners.forEach(listener => listener(name, request))
      }
    }
    return request
  },

  setIconSize: (size: IconSize) => {
    set({ iconSize: size, selectionMode: false, selectedIconKeys: [] })
    void setSetting('iconSize', size).catch(e => {
      console.error('Failed to persist icon size:', e)
    })
    get().fetchIcons()
  },

  setIconCornerRadius: (radius: number) => {
    const normalizedRadius = Math.round(
      Math.max(ICON_CORNER_RADIUS_MIN, Math.min(ICON_CORNER_RADIUS_MAX, radius))
    )
    set({ iconCornerRadius: normalizedRadius })
    void setSetting('iconCornerRadius', normalizedRadius).catch(e => {
      console.error('Failed to persist icon corner radius:', e)
    })
  },

  setIconOpacity: (opacity: number) => {
    const normalizedOpacity = Math.round(
      Math.max(ICON_OPACITY_MIN, Math.min(ICON_OPACITY_MAX, opacity))
    )
    set({ iconOpacity: normalizedOpacity })
    void setSetting('iconOpacity', normalizedOpacity).catch(e => {
      console.error('Failed to persist icon opacity:', e)
    })
  },

  setWindowMode: (mode: WindowMode) => {
    set({ windowMode: mode, windowGeometryPending: true })
    void setSetting('windowMode', mode).catch(e => {
      console.error('Failed to persist window mode:', e)
    })
    void get().applyWindowMode(mode)
  },

  setTitleLineCount: (count: TitleLineCount) => {
    set({ titleLineCount: count })
    void setSetting('titleLineCount', count).catch(e => {
      console.error('Failed to persist title line count:', e)
    })
  },

  setLaunchpadGridViewMode: (mode: LaunchpadGridViewMode) => {
    set({ launchpadGridViewMode: mode, selectionMode: false, selectedIconKeys: [] })
    void setSetting('launchpadGridViewMode', mode).catch(e => {
      console.error('Failed to persist launchpad grid view mode:', e)
    })
  },

  setDockEnabled: (enabled: boolean) => {
    set({ dockEnabled: enabled })
    void setSetting('dockEnabled', enabled).catch(e => {
      console.error('Failed to persist dock enabled state:', e)
    })
  },

  setIconContextMenuMode: (mode: IconContextMenuMode) => {
    set({ iconContextMenuMode: mode })
    void setSetting('iconContextMenuMode', mode).catch(e => {
      console.error('Failed to persist icon context menu mode:', e)
    })
  },

  enterSelectionMode: (initialKey?: string) => {
    set(state => {
      const selectableKeySet = resolveSelectableIconKeySet(state.icons)
      const selectedIconKeys = state.selectedIconKeys.filter(key => selectableKeySet.has(key))
      if (!initialKey) {
        return { selectionMode: true, selectedIconKeys }
      }
      if (!selectableKeySet.has(initialKey)) {
        return { selectionMode: true, selectedIconKeys }
      }
      if (selectedIconKeys.includes(initialKey)) {
        return { selectionMode: true, selectedIconKeys }
      }
      return {
        selectionMode: true,
        selectedIconKeys: [...selectedIconKeys, initialKey],
      }
    })
  },

  toggleSelectIcon: (key: string) => {
    set(state => {
      if (!state.selectionMode) {
        return {}
      }
      const selectableKeySet = resolveSelectableIconKeySet(state.icons)
      const selectedIconKeys = state.selectedIconKeys.filter(currentKey =>
        selectableKeySet.has(currentKey)
      )
      if (!selectableKeySet.has(key)) {
        return {
          selectedIconKeys,
        }
      }
      const selected = selectedIconKeys.includes(key)
      const nextSelectedKeys = selected
        ? selectedIconKeys.filter(currentKey => currentKey !== key)
        : [...selectedIconKeys, key]

      return {
        selectedIconKeys: nextSelectedKeys,
      }
    })
  },

  unselectIcons: (keys: string[]) => {
    if (keys.length === 0) return
    const keySet = new Set(keys)
    set(state => {
      const nextSelectedKeys = state.selectedIconKeys.filter(currentKey => !keySet.has(currentKey))
      return {
        selectedIconKeys: nextSelectedKeys,
      }
    })
  },

  clearSelection: () => {
    if (get().selectionMode || get().selectedIconKeys.length)
      set({ selectionMode: false, selectedIconKeys: [] })
  },

  hideSelectedIcons: async () => {
    const { selectedIconKeys, icons } = get()
    if (selectedIconKeys.length === 0) return

    const selectedKeySet = new Set(selectedIconKeys)
    const targets: IconMutationTarget[] = icons
      .filter(icon => selectedKeySet.has(buildIconSelectionKey(icon)))
      .map(icon => ({ id: icon.id }))

    if (targets.length === 0) return

    try {
      if ((await hiddenIcons.hide(targets)) === null) return
      set({ selectionMode: false, selectedIconKeys: [] })
      await get().fetchIcons()
    } catch (e) {
      console.error('Failed to hide icons:', e)
    }
  },

  hideIcon: async (icon: DesktopIcon) => {
    try {
      if ((await hiddenIcons.hide([{ id: icon.id }])) === null) return
      set(state => ({
        selectedIconKeys: state.selectedIconKeys.filter(key => key !== buildIconSelectionKey(icon)),
      }))
      await get().fetchIcons()
    } catch (e) {
      console.error('Failed to hide icon:', e)
    }
  },

  deleteIcon: async (icon: DesktopIcon) => {
    try {
      await invoke<number>('delete_icons', { targets: [{ id: icon.id }] })
      set(state => ({
        selectedIconKeys: state.selectedIconKeys.filter(key => key !== buildIconSelectionKey(icon)),
      }))
      await get().fetchIcons()
    } catch (e) {
      console.error('Failed to delete icon:', e)
    }
  },

  deleteSelectedIcons: async () => {
    const { selectedIconKeys, icons } = get()
    if (selectedIconKeys.length === 0) return

    const selectedKeySet = new Set(selectedIconKeys)
    const targets: IconMutationTarget[] = icons
      .filter(icon => selectedKeySet.has(buildIconSelectionKey(icon)))
      .map(icon => ({ id: icon.id }))

    if (targets.length === 0) return

    try {
      await invoke<number>('delete_icons', { targets })
      set({ selectionMode: false, selectedIconKeys: [] })
      await get().fetchIcons()
    } catch (e) {
      console.error('Failed to delete icons:', e)
    }
  },

  showShellContextMenu: async (icon, revealLabel) => {
    try {
      const selectedVerb = await invoke<string | null>('show_shell_context_menu', {
        path: icon.shell_path || icon.path,
        iconId: icon.id,
        revealLabel,
      })
      if (selectedVerb === null) {
        return
      }
      if (selectedVerb.toLowerCase() === 'rename') {
        set({ renameTriggerPath: icon.path })
        return
      }
      if (!shouldRefreshAfterShellMenuVerb(selectedVerb)) {
        return
      }

      await get().fetchIcons()
    } catch (e) {
      console.error('显示 Windows Shell 右键菜单失败：', e)
    }
  },

  applyWindowMode: async (mode: WindowMode, preservePosition?: boolean) => {
    const request = ++windowModeRequest
    set({ windowGeometryPending: true })
    try {
      if (mode === 'fullscreen') {
        await invoke('set_window_mode', { mode })
      } else {
        const config = WINDOW_SIZE_CONFIG[mode]
        await invoke('set_window_mode', {
          mode,
          width: config.width,
          height: config.height,
          preservePosition,
        })
      }
      await waitForWindowGeometrySync()
    } catch (e) {
      console.error('Failed to set window mode:', e)
    } finally {
      if (request === windowModeRequest) set({ windowGeometryPending: false })
    }
  },

  hydrateSettings: async () => {
    const [
      iconSize,
      iconCornerRadius,
      iconOpacity,
      windowMode,
      titleLineCount,
      launchpadGridViewMode,
      dockEnabled,
      iconContextMenuMode,
      customNames,
    ] = await Promise.all([
      getSetting('iconSize'),
      getSetting('iconCornerRadius'),
      getSetting('iconOpacity'),
      getSetting('windowMode'),
      getSetting('titleLineCount'),
      getSetting('launchpadGridViewMode'),
      getSetting('dockEnabled'),
      getSetting('iconContextMenuMode'),
      loadCustomNames(),
    ])
    const current = get()
    const nextState: Partial<IconStore> = {}

    if (current.iconSize !== iconSize) {
      nextState.iconSize = iconSize
    }
    if (current.iconCornerRadius !== iconCornerRadius) {
      nextState.iconCornerRadius = iconCornerRadius
    }
    if (current.iconOpacity !== iconOpacity) {
      nextState.iconOpacity = iconOpacity
    }
    if (current.windowMode !== windowMode) {
      nextState.windowMode = windowMode
    }
    if (current.titleLineCount !== titleLineCount) {
      nextState.titleLineCount = titleLineCount
    }
    if (current.launchpadGridViewMode !== launchpadGridViewMode) {
      nextState.launchpadGridViewMode = launchpadGridViewMode
    }
    if (current.dockEnabled !== dockEnabled) {
      nextState.dockEnabled = dockEnabled
    }
    if (current.iconContextMenuMode !== iconContextMenuMode) {
      nextState.iconContextMenuMode = iconContextMenuMode
    }
    if (
      Object.keys(customNames).length !== Object.keys(current.customNames).length ||
      Object.keys(customNames).some(key => current.customNames[key] !== customNames[key])
    ) {
      nextState.customNames = customNames
    }

    if (Object.keys(nextState).length > 0) {
      set(nextState)
    }
  },

  setCustomName: (path: string, name: string) => {
    const trimmed = name.trim()
    set(state => {
      const next = { ...state.customNames }
      if (trimmed.length === 0) {
        delete next[path]
      } else {
        next[path] = trimmed
      }
      void saveCustomNames(next).catch(e => {
        console.error('Failed to persist custom names:', e)
      })
      return { customNames: next }
    })
  },

  clearCustomName: (path: string) => {
    set(state => {
      if (!(path in state.customNames)) return {}
      const next = { ...state.customNames }
      delete next[path]
      void saveCustomNames(next).catch(e => {
        console.error('Failed to persist custom names:', e)
      })
      return { customNames: next }
    })
  },

  clearRenameTrigger: () => {
    set({ renameTriggerPath: null })
  },

  renameIconSource: async (icon, name) => {
    const renamed = await invoke<
      Array<
        Pick<
          DesktopIcon,
          'id' | 'name' | 'path' | 'target_path' | 'shell_path' | 'working_directory' | 'item_type'
        > & {
          old_path: string
          refresh_icon: boolean
        }
      >
    >('rename_icon_entry', { id: icon.id, name })
    // Publish only after the file move and snapshot save both succeed. IDs stay
    // stable, so folder membership, item size and layout positions are retained.
    set(state => {
      const customNames = { ...state.customNames }
      const updates = new Map(
        renamed.map(({ old_path, refresh_icon: _refreshIcon, ...item }) => {
          if (item.id === icon.id) {
            delete customNames[old_path]
            delete customNames[item.path]
          } else if (old_path !== item.path && old_path in customNames) {
            customNames[item.path] = customNames[old_path]
            delete customNames[old_path]
          }
          return [item.id, item] as const
        })
      )
      return {
        icons: state.icons.map(item =>
          updates.has(item.id) ? { ...item, ...updates.get(item.id) } : item
        ),
        customNames,
      }
    })
    void saveCustomNames(get().customNames).catch(error => {
      console.error('Failed to persist custom names after file rename:', error)
    })
    if (renamed.some(item => item.refresh_icon)) await get().fetchIcons()
  },

  requestIconEdit: (icon: DesktopIcon) => {
    set({ editRequestedIcon: icon })
  },

  clearIconEditRequest: () => {
    set({ editRequestedIcon: null })
  },

  setSelectedIconKeys: (keys: string[]) => {
    set(state => {
      if (!state.selectionMode) return {}
      const selectableKeySet = resolveSelectableIconKeySet(state.icons)
      const seen = new Set<string>()
      const nextSelectedKeys: string[] = []
      for (const key of keys) {
        if (!selectableKeySet.has(key) || seen.has(key)) continue
        seen.add(key)
        nextSelectedKeys.push(key)
      }
      if (
        nextSelectedKeys.length === state.selectedIconKeys.length &&
        nextSelectedKeys.every((k, i) => k === state.selectedIconKeys[i])
      ) {
        return {}
      }
      return { selectedIconKeys: nextSelectedKeys }
    })
  },
}))
