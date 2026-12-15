import type { ThemeMode } from '../types'
import type { AppearanceSettings } from './appearance'
import {
  isBackgroundBlur,
  isBackgroundOverlay,
  isForegroundTone,
  isLaunchpadBackgroundImage,
  normalizeThemeAccentColor,
} from './appearancePolicy'
import { BUILTIN_WALLPAPERS } from './builtinWallpapers'
import { isFolderMaterial } from './folderMaterialPolicy'

export type AppearanceProfile = AppearanceSettings & {
  themeMode: ThemeMode
  backgroundSource: string
}

export type AppearancePreset = {
  id: string
  name: string
  profile: AppearanceProfile
}

const light: AppearanceProfile = {
  themeMode: 'light',
  accentColor: '#2862b5',
  selectedForegroundTone: 'white',
  labelTone: 'black',
  folderMaterial: 'glass',
  backgroundImage: '',
  backgroundSource: '',
  backgroundOverlay: 0,
  backgroundBlur: 0,
}

const dark: AppearanceProfile = {
  ...light,
  themeMode: 'dark',
  accentColor: '#aabdf2',
  selectedForegroundTone: 'black',
  labelTone: 'white',
}

function wallpaper(id: string) {
  const item = BUILTIN_WALLPAPERS.find(wallpaper => wallpaper.id === id)
  if (!item) throw new Error(`Unknown built-in wallpaper: ${id}`)
  return { backgroundImage: item.src, backgroundSource: `builtin:${item.id}` }
}

export const BUILTIN_APPEARANCE_PRESETS: readonly AppearancePreset[] = [
  { id: 'light', name: '纯净浅色', profile: light },
  { id: 'dark', name: '纯净深色', profile: dark },
  {
    id: 'orchard',
    name: '青苹果',
    profile: {
      ...light,
      ...wallpaper('cartoon-apple'),
      accentColor: '#486528',
      backgroundOverlay: 20,
      backgroundBlur: 8,
    },
  },
  {
    id: 'coast',
    name: '海岸薄雾',
    profile: {
      ...dark,
      ...wallpaper('ocean-highway'),
      accentColor: '#8adbcc',
      backgroundOverlay: 52,
      backgroundBlur: 28,
    },
  },
  {
    id: 'campfire',
    name: '星夜篝火',
    profile: {
      ...dark,
      ...wallpaper('starry-sky'),
      accentColor: '#efbf78',
      backgroundOverlay: 30,
      backgroundBlur: 12,
    },
  },
]

export function isAppearanceProfile(value: unknown): value is AppearanceProfile {
  if (!value || typeof value !== 'object') return false
  const profile = value as Partial<AppearanceProfile>
  return (
    (profile.themeMode === 'system' ||
      profile.themeMode === 'light' ||
      profile.themeMode === 'dark') &&
    typeof profile.accentColor === 'string' &&
    (profile.accentColor === '' || normalizeThemeAccentColor(profile.accentColor) !== null) &&
    isForegroundTone(profile.selectedForegroundTone) &&
    isForegroundTone(profile.labelTone) &&
    isFolderMaterial(profile.folderMaterial) &&
    (profile.backgroundImage === '' || isLaunchpadBackgroundImage(profile.backgroundImage)) &&
    typeof profile.backgroundSource === 'string' &&
    isBackgroundOverlay(profile.backgroundOverlay) &&
    isBackgroundBlur(profile.backgroundBlur)
  )
}

const profileKeys = Object.keys(light) as (keyof AppearanceProfile)[]

export function matchesAppearance(current: AppearanceProfile, preset: AppearanceProfile) {
  return profileKeys.every(key => current[key] === preset[key])
}
