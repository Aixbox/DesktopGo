import { invoke } from '@tauri-apps/api/core'
import { getSetting, peekSetting, type SettingValueMap } from './settingsStore'
import { applyFolderMaterial } from './folderMaterialAppearance'
import type { FolderMaterial } from './folderMaterialPolicy'
import {
  backgroundBlurToPixels,
  clampBackgroundOverlay,
  deriveAccentPalette,
  extractAccentColorFromPixels,
  isLaunchpadBackgroundDataUri,
  isLaunchpadBackgroundImage,
  normalizeThemeAccentColor,
  DEFAULT_FOREGROUND_TONE,
  FOREGROUND_TONE_COLOR,
  LABEL_TONE_TEXT_SHADOW,
  type ForegroundTone,
} from './appearancePolicy'

export {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MAX_PX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_OVERLAY_MAX,
  BACKGROUND_OVERLAY_MIN,
  DEFAULT_BACKGROUND_BLUR,
  DEFAULT_BACKGROUND_OVERLAY,
  DEFAULT_FOREGROUND_TONE,
  DEFAULT_THEME_ACCENT_COLOR,
  MAX_BACKGROUND_DATA_URI_LENGTH,
  THEME_ACCENT_PRESETS,
  backgroundBlurToPixels,
  clampBackgroundBlur,
  clampBackgroundOverlay,
  deriveAccentPalette,
  extractAccentColorFromPixels,
  getAccentForegroundColor,
  isForegroundTone,
  isLaunchpadBackgroundDataUri,
  isLaunchpadBackgroundImage,
  normalizeThemeAccentColor,
  type ForegroundTone,
} from './appearancePolicy'

export const MAX_BACKGROUND_FILE_BYTES = 12 * 1024 * 1024

export const BACKGROUND_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const CROP_ASPECT_MIN = 0.5
const CROP_ASPECT_MAX = 3

/** 把窗口宽高比收敛到背景取景框的合理区间，避免极端比例下取景框过扁/过窄。 */
export function clampCropAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 16 / 9
  return Math.min(CROP_ASPECT_MAX, Math.max(CROP_ASPECT_MIN, aspect))
}
const APPEARANCE_CSS_VARIABLES = [
  '--appearance-accent',
  '--accent-selected-foreground-light',
  '--accent-selected-foreground-dark',
  '--primary',
  '--primary-foreground',
  '--ring',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
] as const

export type AppearanceSettings = {
  accentColor: string
  folderMaterial: FolderMaterial
  backgroundImage: string
  /** Local provenance of the installed image; never forwarded as raw metadata. */
  backgroundSource?: string
  /** 背景蒙版浓度百分比，越大越接近纯色底。 */
  backgroundOverlay: number
  /** 背景模糊强度百分比，渲染时换算为模糊半径。 */
  backgroundBlur: number
  /** 自定义壁纸上图标标题的颜色调。 */
  labelTone: ForegroundTone
  /** 选中态控件（开关圆点、复选框、主按钮）的前景色调，仅在设置主题色后生效。 */
  selectedForegroundTone: ForegroundTone
}

export type BackgroundImageErrorCode = 'format' | 'file-size' | 'decode' | 'output-size'

export class BackgroundImageError extends Error {
  readonly code: BackgroundImageErrorCode

  constructor(code: BackgroundImageErrorCode) {
    super(code)
    this.name = 'BackgroundImageError'
    this.code = code
  }
}

type PanelAppearance = Pick<
  AppearanceSettings,
  'accentColor' | 'folderMaterial' | 'selectedForegroundTone'
>

export function applyPanelAppearance({
  accentColor,
  folderMaterial,
  selectedForegroundTone,
}: PanelAppearance): void {
  const root = document.documentElement
  const normalizedAccent = normalizeThemeAccentColor(accentColor)

  if (normalizedAccent) {
    const palette = deriveAccentPalette(normalizedAccent)
    root.style.setProperty('--appearance-accent', normalizedAccent)
    if (palette) {
      root.style.setProperty('--accent-selected-foreground-light', palette.selectedForegroundLight)
      root.style.setProperty('--accent-selected-foreground-dark', palette.selectedForegroundDark)
    }
    const selectedForeground =
      FOREGROUND_TONE_COLOR[selectedForegroundTone ?? DEFAULT_FOREGROUND_TONE]
    root.style.setProperty('--primary', normalizedAccent)
    root.style.setProperty('--primary-foreground', selectedForeground)
    root.style.setProperty('--ring', normalizedAccent)
    root.style.setProperty('--sidebar-primary', normalizedAccent)
    root.style.setProperty('--sidebar-primary-foreground', selectedForeground)
  } else {
    for (const variable of APPEARANCE_CSS_VARIABLES) root.style.removeProperty(variable)
  }
  applyFolderMaterial(folderMaterial)
}

// Reflect only successfully applied values, not the saved preferences. An external
// style change or preview invalidates the corresponding DOM evidence.
let appliedAppearance: AppearanceSettings | undefined
export function currentAppearance() {
  return appliedAppearance && { ...appliedAppearance }
}

export function applyAppearance(appearance: AppearanceSettings): void {
  applyPanelAppearance(appearance)
  const { backgroundImage, backgroundOverlay, backgroundBlur, labelTone } = appearance
  const root = document.documentElement

  // 图标标题颜色：黑字时把深色投影换成浅色投影，保证浅色壁纸上可读。
  const tone = labelTone ?? DEFAULT_FOREGROUND_TONE
  root.style.setProperty('--launchpad-label-color', FOREGROUND_TONE_COLOR[tone])
  root.style.setProperty('--launchpad-label-text-shadow', LABEL_TONE_TEXT_SHADOW[tone])

  if (isLaunchpadBackgroundImage(backgroundImage)) {
    const overlay = clampBackgroundOverlay(backgroundOverlay)
    const blurPixels = backgroundBlurToPixels(backgroundBlur)
    root.style.setProperty('--launchpad-background-image', `url("${backgroundImage}")`)
    root.style.setProperty('--launchpad-background-overlay', `${overlay / 100}`)
    root.style.setProperty('--launchpad-background-blur', `${blurPixels}px`)
    root.dataset.launchpadBackground = 'custom'
  } else {
    root.style.removeProperty('--launchpad-background-image')
    root.style.removeProperty('--launchpad-background-overlay')
    root.style.removeProperty('--launchpad-background-blur')
    delete root.dataset.launchpadBackground
  }
}

/** Preview painting deliberately does not replace the committed consumer. */
export function installAppearance(appearance: AppearanceSettings) {
  applyAppearance(appearance)
  appliedAppearance = { ...appearance }
}

export async function getSavedPanelAppearance(read = getSetting): Promise<PanelAppearance> {
  const [accentColor, folderMaterial, selectedForegroundTone] = await Promise.all([
    read('themeAccentColor'),
    read('folderMaterial'),
    read('selectedForegroundTone'),
  ])
  return { accentColor, folderMaterial, selectedForegroundTone }
}

async function existingSetting<K extends keyof SettingValueMap>(key: K) {
  const value = await peekSetting(key)
  if (value === null) throw new Error('Appearance not initialized')
  return value
}

/** Preview reads must never initialize or migrate the settings store. */
export async function getSavedAppearance(
  read: typeof getSetting = existingSetting
): Promise<AppearanceSettings> {
  const [panel, backgroundImage, backgroundOverlay, backgroundBlur, labelTone, backgroundSource] =
    await Promise.all([
      getSavedPanelAppearance(read),
      read('launchpadBackgroundImage'),
      read('launchpadBackgroundOverlay'),
      read('launchpadBackgroundBlur'),
      read('launchpadLabelTone'),
      read('launchpadBackgroundSource'),
    ])
  return {
    ...panel,
    backgroundImage,
    backgroundOverlay,
    backgroundBlur,
    labelTone,
    backgroundSource,
  }
}

export async function applySavedAppearance(): Promise<AppearanceSettings> {
  const appearance = await getSavedAppearance(getSetting)
  installAppearance(appearance)
  return appearance
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new BackgroundImageError('decode'))
    reader.readAsDataURL(blob)
  })
}

function canvasToDataUri(canvas: HTMLCanvasElement, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(new BackgroundImageError('decode'))
          return
        }
        blobToDataUri(blob).then(resolve, reject)
      },
      'image/webp',
      quality
    )
  })
}

function resizeCanvas(source: HTMLCanvasElement, scale: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.width * scale))
  canvas.height = Math.max(1, Math.round(source.height * scale))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new BackgroundImageError('decode')
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function encodeBackgroundCanvas(source: HTMLCanvasElement): Promise<string> {
  let canvas = source
  for (let pass = 0; pass < 3; pass += 1) {
    for (const quality of [0.82, 0.72, 0.62]) {
      const dataUri = await canvasToDataUri(canvas, quality)
      if (isLaunchpadBackgroundDataUri(dataUri)) return dataUri
    }
    canvas = resizeCanvas(canvas, 0.8)
  }
  throw new BackgroundImageError('output-size')
}

export async function prepareLaunchpadBackground(
  file: File
): Promise<{ dataUri: string; accentColor: string | null }> {
  if (!BACKGROUND_MIME_TYPES.has(file.type)) throw new BackgroundImageError('format')
  if (file.size > MAX_BACKGROUND_FILE_BYTES) throw new BackgroundImageError('file-size')
  return prepareLaunchpadBackgroundFromBlob(file)
}

/**
 * 内置壁纸与必应壁纸的取用入口：来源已限定为应用内置资源或 Rust 侧下载的
 * 官方图片 data URI，无需再做文件类型/大小校验，直接进入解码与压缩管线。
 */
export async function prepareLaunchpadBackgroundFromBlob(
  blob: Blob
): Promise<{ dataUri: string; accentColor: string | null }> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch {
    throw new BackgroundImageError('decode')
  }

  try {
    const scale = Math.min(1, 1920 / bitmap.width, 1200 / bitmap.height)
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new BackgroundImageError('decode')
    context.drawImage(bitmap, 0, 0, width, height)

    const sampleCanvas = document.createElement('canvas')
    sampleCanvas.width = 64
    sampleCanvas.height = 64
    const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true })
    if (!sampleContext) throw new BackgroundImageError('decode')
    sampleContext.drawImage(canvas, 0, 0, 64, 64)
    const accentColor = extractAccentColorFromPixels(sampleContext.getImageData(0, 0, 64, 64).data)
    const dataUri = await encodeBackgroundCanvas(canvas)
    return { dataUri, accentColor }
  } finally {
    bitmap.close()
  }
}

/**
 * 把用户选定的原始图片另存到本机（与压缩后的背景分开存放），
 * 供「调整取景」始终基于原图无损重新取景。失败由调用方自行降级处理。
 */
export async function saveBackgroundOriginal(blob: Blob): Promise<void> {
  const dataUri = await blobToDataUri(blob)
  await invoke('save_background_original', { dataUri })
}

/** 读取已保存的原图 data URI；从未保存过时返回 null。 */
export async function loadBackgroundOriginal(): Promise<string | null> {
  return invoke<string | null>('load_background_original')
}

/** 移除背景时同步清理已保存的原图文件。 */
export async function clearBackgroundOriginal(): Promise<void> {
  await invoke('clear_background_original')
}
