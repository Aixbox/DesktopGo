import {
  DEFAULT_THEME_ACCENT_COLOR,
  FOREGROUND_TONE_COLOR,
  extractAccentColorFromPixels,
  getAccentForegroundColor,
  isBackgroundOverlay,
  normalizeThemeAccentColor,
} from '../../../lib/appearancePolicy'
import type { SettingValueMap } from '../../../lib/settingsStore'

export type ThemeValues = Pick<
  SettingValueMap,
  'themeMode' | 'themeAccentColor' | 'launchpadLabelTone' | 'selectedForegroundTone'
>
export type VisualBaseline = ThemeValues & Pick<SettingValueMap, 'launchpadBackgroundOverlay'>

function linear(byte: number) {
  const x = byte / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
function luminance(r: number, g: number, b: number) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
function colorLight(color: string) {
  return luminance(
    parseInt(color.slice(1, 3), 16),
    parseInt(color.slice(3, 5), 16),
    parseInt(color.slice(5), 16)
  )
}
function contrast(a: number, b: number) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
const darkText = colorLight(FOREGROUND_TONE_COLOR.black)
const hex = (channels: number[]) =>
  '#' + channels.map(x => Math.round(x).toString(16).padStart(2, '0')).join('')

/** Match the two scrims in globals.css. Compare the lower decile, not just a global mean. */
export function measureWallpaper(samples: Uint8ClampedArray, overlay: number) {
  if (
    !isBackgroundOverlay(overlay) ||
    !samples.length ||
    samples.length % 4 ||
    samples.length > 256 * 256 * 4
  )
    return null
  const white: number[] = [],
    black: number[] = []
  const buckets = new Map<number, { count: number; sum: number[] }>()
  let total = 0
  const a = overlay / 100
  for (let i = 0; i < samples.length; i += 4) {
    // A transparent sample has no known backdrop; do not claim an estimated contrast for it.
    if (samples[i + 3] !== 255) return null
    const r = samples[i],
      g = samples[i + 1],
      b = samples[i + 2]
    total += luminance(r, g, b)
    const id = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
    const bucket = buckets.get(id) ?? { count: 0, sum: [0, 0, 0] }
    bucket.count++
    bucket.sum[0] += r
    bucket.sum[1] += g
    bucket.sum[2] += b
    buckets.set(id, bucket)
    const x = r * (1 - a),
      y = g * (1 - a),
      z = b * (1 - a)
    white.push(contrast(1, luminance(x + 10 * a, y + 13 * a, z + 20 * a)))
    black.push(contrast(darkText, luminance(x + 240 * a, y + 240 * a, z + 245 * a)))
  }
  const dominant = [...buckets.values()].sort((x, y) => y.count - x.count)[0]
  const decile = (values: number[]) => values.sort((x, y) => x - y)[Math.floor(values.length * 0.1)]
  return {
    brightness: total / white.length,
    dominant: hex(dominant.sum.map(x => x / dominant.count)),
    accent: extractAccentColorFromPixels(samples) ?? DEFAULT_THEME_ACCENT_COLOR,
    whiteOnDark: decile(white),
    blackOnLight: decile(black),
  }
}

export type VisualMetrics = NonNullable<ReturnType<typeof measureWallpaper>>

/** Only a color may cross the model boundary. The app always chooses tones and settings. */
export function suggestTheme(
  metrics: VisualMetrics,
  current: VisualBaseline,
  modelAccent?: string
) {
  const dark =
    metrics.whiteOnDark > metrics.blackOnLight ||
    (metrics.whiteOnDark === metrics.blackOnLight && metrics.brightness < 0.5)
  let accent = normalizeThemeAccentColor(modelAccent ?? '') ?? metrics.accent
  // Keep both automatic foregrounds and explicitly configured controls readable.
  const channels = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16))
  for (
    let step = 1;
    contrast(colorLight(accent), colorLight(getAccentForegroundColor(accent))) < 4.5 && step <= 20;
    step++
  ) {
    accent = hex(channels.map(x => x * (1 - step / 20)))
  }
  const values: ThemeValues = {
    themeMode: dark ? 'dark' : 'light',
    launchpadLabelTone: dark ? 'white' : 'black',
    themeAccentColor: accent,
    selectedForegroundTone:
      getAccentForegroundColor(accent) === FOREGROUND_TONE_COLOR.white ? 'white' : 'black',
  }
  const changed = (Object.keys(values) as (keyof ThemeValues)[]).filter(
    key => values[key] !== current[key]
  )
  const pick = (source: ThemeValues): Partial<ThemeValues> =>
    Object.fromEntries(changed.map(key => [key, source[key]]))
  return {
    metrics,
    values,
    before: pick(current),
    after: pick(values),
    lowContrast: Math.max(metrics.whiteOnDark, metrics.blackOnLight) < 4.5,
    source: normalizeThemeAccentColor(modelAccent ?? '') ? ('vision' as const) : ('local' as const),
  }
}
export type ThemeSuggestion = ReturnType<typeof suggestTheme>
