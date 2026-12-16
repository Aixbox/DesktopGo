import type { IconSize, LaunchpadGridViewMode, LaunchpadOpenFocusTarget } from '@/types'
import { getSetting, saveSettings, setSetting } from './settingsStore'

export interface OnboardingPreferences {
  launchpadGridViewMode: LaunchpadGridViewMode
  iconSize: IconSize
  dockEnabled: boolean
  launchpadOpenFocusTarget: LaunchpadOpenFocusTarget
}

export interface OnboardingState {
  shortcut: string
  preferences: OnboardingPreferences
}

export async function readOnboardingState(): Promise<OnboardingState> {
  const [shortcut, launchpadGridViewMode, iconSize, dockEnabled, launchpadOpenFocusTarget] =
    await Promise.all([
      getSetting('launchpadShortcut'),
      getSetting('launchpadGridViewMode'),
      getSetting('iconSize'),
      getSetting('dockEnabled'),
      getSetting('launchpadOpenFocusTarget'),
    ])
  return {
    shortcut,
    preferences: { launchpadGridViewMode, iconSize, dockEnabled, launchpadOpenFocusTarget },
  }
}

export async function loadOnboarding(): Promise<OnboardingState | null> {
  return (await getSetting('onboardingPending')) ? readOnboardingState() : null
}

export async function finishOnboarding(
  initial: OnboardingPreferences,
  draft?: OnboardingPreferences
) {
  const undo: Array<() => Promise<void>> = []
  try {
    if (draft) {
      // 设置窗口也可能在运行。只提交用户在引导页改过的项。
      for (const key of Object.keys(draft) as Array<keyof OnboardingPreferences>) {
        if (initial[key] === draft[key]) continue
        const previous = await getSetting(key)
        await setSetting(key, draft[key])
        undo.push(() => setSetting(key, previous))
      }
    }
    if (await getSetting('onboardingPending')) {
      await setSetting('onboardingPending', false)
      undo.push(() => setSetting('onboardingPending', true))
    }
    if (undo.length > 0) await saveSettings()
  } catch (error) {
    // plugin-store 的 set 会先更新共享内存，显式保存失败时也需要恢复。
    await Promise.allSettled(undo.map(restore => restore()))
    throw error
  }
}
