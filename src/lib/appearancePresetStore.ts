import { LazyStore } from '@tauri-apps/plugin-store'
import { getSavedAppearance, loadBackgroundOriginal } from './appearance'
import { isLaunchpadBackgroundDataUri } from './appearancePolicy'
import { isAppearanceProfile, matchesAppearance, type AppearanceProfile } from './appearancePresets'
import { getSetting, saveSettings, setSetting } from './settingsStore'

const path = import.meta.env.DEV ? 'dev/originalAppearance.json' : 'originalAppearance.json'
const originalStore = new LazyStore(path, { defaults: {}, autoSave: false })
let originalRequest: Promise<AppearanceProfile> | undefined

export async function loadAppearanceProfile(): Promise<AppearanceProfile> {
  const [appearance, themeMode, backgroundSource] = await Promise.all([
    getSavedAppearance(),
    getSetting('themeMode'),
    getSetting('launchpadBackgroundSource'),
  ])
  return { ...appearance, themeMode, backgroundSource }
}

async function captureOriginal(current: AppearanceProfile) {
  const saved = await originalStore.get<unknown>('profile')
  if (isAppearanceProfile(saved)) return saved

  const original = isLaunchpadBackgroundDataUri(current.backgroundImage)
    ? await loadBackgroundOriginal()
    : null
  await originalStore.set('original', original)
  await originalStore.set('profile', current)
  try {
    await originalStore.save()
  } catch (error) {
    await originalStore.delete('profile')
    throw error
  }
  return current
}

export function getOriginalAppearance(current: AppearanceProfile) {
  originalRequest ??= captureOriginal(current).catch(error => {
    originalRequest = undefined
    throw error
  })
  return originalRequest
}

export async function getCropOriginal(image: string, original: AppearanceProfile | null) {
  if (!image) return null
  if (!isLaunchpadBackgroundDataUri(image)) return image
  if (image !== original?.backgroundImage) return loadBackgroundOriginal()
  const source = await originalStore.get<unknown>('original')
  return typeof source === 'string' && /^data:image\/(?:jpeg|png|webp);base64,/i.test(source)
    ? source
    : null
}

async function writeProfile(profile: AppearanceProfile) {
  const writes = await Promise.allSettled([
    setSetting('themeMode', profile.themeMode),
    setSetting('themeAccentColor', profile.accentColor),
    setSetting('selectedForegroundTone', profile.selectedForegroundTone),
    setSetting('launchpadLabelTone', profile.labelTone),
    setSetting('folderMaterial', profile.folderMaterial),
    setSetting('launchpadBackgroundImage', profile.backgroundImage),
    setSetting('launchpadBackgroundSource', profile.backgroundSource),
    setSetting('launchpadBackgroundOverlay', profile.backgroundOverlay),
    setSetting('launchpadBackgroundBlur', profile.backgroundBlur),
  ])
  const failed = writes.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
  if (!matchesAppearance(await loadAppearanceProfile(), profile)) {
    throw new Error('Failed to verify appearance settings')
  }
  await saveSettings()
}

export async function saveAppearancePreset(next: AppearanceProfile, previous: AppearanceProfile) {
  await getOriginalAppearance(previous)
  try {
    await writeProfile(next)
  } catch (error) {
    await writeProfile(previous)
    throw error
  }
}
