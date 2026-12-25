import { invoke } from '@tauri-apps/api/core'
import { emit } from '@tauri-apps/api/event'
import { getDesktopTileEnabled, setDesktopTileEnabled } from '../../../lib/desktopTile'
import { peekSetting, replaceSetting, type SettingValueMap } from '../../../lib/settingsStore'
import { MAIN_WINDOW_APPEARANCE_SYNC_EVENT } from '../../../lib/windowPersistent'
import { WINDOW_SIZE_CONFIG } from '../../../types/index'
import { success, type SettingKey, type PublicSettings } from '../contracts/index'
import { publicValue, describeSetting, settingKeys, type SettingsSnapshot } from '../settings/index'
import type { createWallpaperBindings, LocalWallpaper } from '../settings/wallpapers'
import {
  isShortcut,
  StaleEffect,
  shortcuts,
  wallpaper,
  type Change,
  type EffectsPort,
  type Observations,
} from './index'

export interface DesktopConsumers {
  /** W11 supplies actual mounted consumers, never a second getSetting(). Missing = unknown. */
  effective(key: SettingKey): Promise<unknown>
  /** Wait for consumers (including an open settings window) to reload after a write. */
  refresh(keys: readonly SettingKey[]): Promise<void>
  restartRequired?: readonly SettingKey[]
  wallpaper?: {
    bindings: ReturnType<typeof createWallpaperBindings>
    version: Pick<SettingsSnapshot, 'baseline' | 'revision'>
    /** Local, original bytes only; never selectable by the model. */
    original: LocalWallpaper
  }
}
type Pair = [{ saved: string; active: string | null }, { saved: string; active: string | null }]
const commands: Partial<Record<SettingKey, string>> = {
  launchOnStartup: 'get_launch_on_startup_enabled',
  fileDialogSearchEnabled: 'get_file_dialog_search_enabled',
  windowPersistent: 'get_window_persistent_enabled',
  windowMode: 'get_live_window_mode',
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const isWallpaper = (key: SettingKey) => wallpaper.some(k => k === key)

/** Local host port only. Never register read/write or raw Tauri commands as tools. */
export function desktopEffectsPort(ui: DesktopConsumers): EffectsPort {
  async function observe(k: SettingKey) {
    if (k === 'desktopTileEnabled') return getDesktopTileEnabled()
    const command = commands[k]
    return command ? invoke(command) : ui.effective(k)
  }
  const read: EffectsPort['read'] = async keys => {
    const states: Observations = {}
    if (keys.some(isShortcut)) {
      const pair = await invoke<Pair>('get_shortcut_pair').catch(() => null)
      if (pair)
        for (const [i, key] of shortcuts.entries()) {
          const { saved, active } = pair[i]
          if (
            keys.includes(key) &&
            publicValue(key, saved) !== null &&
            (active === null || publicValue(key, active) !== null)
          )
            states[key] = { saved, effective: active }
        }
    }
    const wall = keys.some(isWallpaper) ? ui.wallpaper?.bindings.snapshot() : null
    await Promise.all(
      keys.map(async k => {
        if (!settingKeys.includes(k) || isShortcut(k) || describeSetting(k).preview === 'none')
          return
        try {
          const saved = publicValue(
            k,
            isWallpaper(k) ? wall?.saved[k as keyof typeof wall.saved] : await peekSetting(k)
          )
          if (saved === null) return
          if (k === 'launchOnStartup') {
            const access = await invoke<string | null>('get_launch_on_startup_access').catch(
              () => null
            )
            const enabled =
              access === 'read-only' || access === 'read-write'
                ? await observe(k).catch(() => null)
                : null
            states[k] = {
              saved,
              effective: publicValue(k, enabled),
              readOnly: access !== 'read-write',
            }
            return
          }
          const observed = isWallpaper(k)
            ? wall?.effective?.[k as keyof typeof wall.saved]
            : await observe(k).catch(() => null)
          const effective = publicValue(k, observed)
          states[k] = {
            saved,
            effective,
            restart:
              (k === 'windowMode' && observed === 'closed') ||
              (!commands[k] && k !== 'desktopTileEnabled' && !!ui.restartRequired?.includes(k)),
          }
        } catch {
          /* unavailable, not a default */
        }
      })
    )
    return states
  }
  async function writeWall(changes: readonly Change[], guard: () => void, restoring: boolean) {
    const ctx = ui.wallpaper
    if (!ctx) throw new Error('unavailable')
    const target = Object.fromEntries(changes.map(c => [c.key, c.after.saved]))
    const previous = await Promise.all(wallpaper.map(k => peekSetting(k)))
    if (previous[0] === null || previous[1] === null) throw new Error('missing')
    const consume = async (local: LocalWallpaper) => {
      const values = [local.image, local.source]
      for (const [i, k] of wallpaper.entries())
        if (previous[i] !== values[i]) {
          guard()
          await replaceSetting(k, previous[i]!, values[i], guard)
        }
      return success(null)
    }
    if (restoring) await consume(ctx.original)
    else if (!(await ctx.bindings.withResolved(ctx.version, target, consume)).ok)
      throw new Error('denied')
  }
  const write: EffectsPort['write'] = async (changes, guard, restoring) => {
    const keys = changes.map(c => c.key)
    const live = await read(keys)
    for (const { key, before } of changes)
      if (
        live[key]?.readOnly ||
        !equal(live[key]?.saved, before.saved) ||
        !equal(live[key]?.effective, before.effective)
      )
        throw new StaleEffect()
    const { key, before, after } = changes[0]
    guard()
    if (isShortcut(key)) {
      const pair = (side: 'before' | 'after') =>
        changes.map(c => ({ saved: c[side].saved, active: c[side].effective }))
      try {
        await invoke('replace_shortcut_pair', { expected: pair('before'), next: pair('after') })
      } catch (error) {
        if (error === 'conflict') throw new StaleEffect()
        throw error
      }
    } else if (isWallpaper(key)) await writeWall(changes, guard, restoring)
    else {
      const enabled = after.effective
      const writesPreference = key === 'desktopTileEnabled' || key === 'launchOnStartup'
      if (!writesPreference && before.saved !== after.saved)
        await replaceSetting(
          key,
          before.saved as SettingValueMap[SettingKey],
          after.saved as SettingValueMap[SettingKey],
          guard
        )
      guard()
      if (before.effective !== enabled) {
        if (key === 'windowMode') {
          const mode = enabled as PublicSettings['windowMode']
          await invoke('set_window_mode', {
            mode,
            ...(mode === 'fullscreen' ? {} : WINDOW_SIZE_CONFIG[mode]),
            preservePosition: restoring,
          })
        } else if (key === 'desktopTileEnabled') await setDesktopTileEnabled(enabled as boolean)
        else if (key === 'launchOnStartup')
          await invoke('update_launch_on_startup_enabled', { enabled })
        else if (key === 'windowPersistent')
          await invoke('sync_window_persistent_state', { enabled })
        else if (key === 'fileDialogSearchEnabled')
          await invoke('set_file_dialog_search_enabled', { enabled })
      }
      // Autostart and tiling also cache the effective flag. Restore a previously
      // divergent saved preference without making a second service transition.
      if (writesPreference) {
        const cached = await peekSetting(key)
        if (cached !== after.saved || key === 'launchOnStartup') {
          if (cached === null || (cached !== before.saved && cached !== enabled))
            throw new Error('conflict')
          guard()
          await replaceSetting(key, cached, after.saved as boolean, guard)
        }
      }
    }
    if (keys.some(k => ['theme', 'wallpaper'].includes(describeSetting(k).category)))
      await emit(MAIN_WINDOW_APPEARANCE_SYNC_EVENT, {})
    await ui.refresh(keys)
  }
  return { read, write }
}

/** Explicit human action; independent of both registrations. */
export { openShortcutSettings as openEffectSettings } from '../../../lib/launchpadShortcut'
