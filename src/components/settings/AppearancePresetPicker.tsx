import { useId } from 'react'
import { ArrowRight, Check, Search } from 'lucide-react'
import {
  FOREGROUND_TONE_COLOR,
  LABEL_TONE_TEXT_SHADOW,
  backgroundBlurToPixels,
} from '@/lib/appearancePolicy'
import {
  BUILTIN_APPEARANCE_PRESETS,
  matchesAppearance,
  type AppearanceProfile,
} from '@/lib/appearancePresets'
import { translate } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const modeNames = { light: '浅色模式', dark: '深色模式', system: '跟随系统' }

export function AppearanceBackdrop({
  profile,
  scale,
}: {
  profile: AppearanceProfile
  scale: number
}) {
  const { themeMode, backgroundImage, backgroundBlur, backgroundOverlay } = profile
  const scrim = {
    light: '240 240 245',
    dark: '10 13 20',
    system: 'var(--launchpad-background-scrim-rgb)',
  }[themeMode]
  const blur = backgroundBlurToPixels(backgroundBlur) * scale
  const imageStyle = {
    backgroundImage: `url("${backgroundImage}")`,
    backgroundPosition: 'center',
    backgroundSize: 'cover',
    filter: `blur(${blur}px)`,
  }
  if (!backgroundImage) {
    return (
      <span
        className={cn(
          'absolute inset-0',
          themeMode === 'dark' ? 'bg-[#1e1e28]' : 'bg-[#f0f0f5]',
          themeMode === 'system' && 'dark:bg-[#1e1e28]'
        )}
      />
    )
  }
  return (
    <>
      {blur > 0 ? <span className="absolute" style={{ ...imageStyle, inset: -3 * blur }} /> : null}
      <span className="absolute inset-0" style={imageStyle} />
      <span
        className="absolute inset-0"
        style={{ backgroundColor: `rgb(${scrim} / ${backgroundOverlay / 100})` }}
      />
    </>
  )
}

function PresetPreview({ profile }: { profile: AppearanceProfile }) {
  return (
    <span
      aria-hidden="true"
      className="relative flex h-20 items-center justify-center overflow-hidden rounded-lg border border-border/60"
    >
      <AppearanceBackdrop profile={profile} scale={0.12} />
      <span className="relative flex flex-col items-center gap-1.5">
        <span
          className={cn(
            'flex h-5 w-[76px] items-center justify-between rounded-full pl-1.5 pr-0.5 shadow-sm',
            profile.themeMode === 'dark'
              ? 'bg-slate-800/90 text-slate-200'
              : 'bg-white/85 text-slate-600',
            profile.themeMode === 'system' && 'dark:bg-slate-800/90 dark:text-slate-200'
          )}
        >
          <Search className="size-2.5" />
          <span className="h-0.5 w-6 rounded-full bg-current opacity-30" />
          <span
            className="grid size-4 place-items-center rounded-full"
            style={{
              backgroundColor: profile.accentColor || 'var(--primary)',
              color: FOREGROUND_TONE_COLOR[profile.selectedForegroundTone],
            }}
          >
            <ArrowRight className="size-3" />
          </span>
        </span>
        <span
          className={cn(
            'text-sm font-semibold leading-none',
            profile.themeMode === 'dark' ? 'text-slate-100' : 'text-slate-900',
            profile.themeMode === 'system' && 'dark:text-slate-100'
          )}
          style={
            profile.backgroundImage
              ? {
                  color: FOREGROUND_TONE_COLOR[profile.labelTone],
                  textShadow: LABEL_TONE_TEXT_SHADOW[profile.labelTone],
                }
              : undefined
          }
        >
          Aa
        </span>
      </span>
    </span>
  )
}

interface AppearancePresetPickerProps {
  original: AppearanceProfile
  current: AppearanceProfile
  disabled: boolean
  saving: boolean
  onSelect: (profile: AppearanceProfile) => void
}

export function AppearancePresetPicker({
  original,
  current,
  disabled,
  saving,
  onSelect,
}: AppearancePresetPickerProps) {
  const group = useId()
  const presets = [
    { id: 'original', name: '原有外观', profile: original },
    ...BUILTIN_APPEARANCE_PRESETS,
  ]
  const active = presets.find(preset => matchesAppearance(current, preset.profile))
  return (
    <div
      role="radiogroup"
      aria-label={translate('外观预设')}
      aria-busy={saving}
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6"
    >
      {presets.map(({ id, name, profile }) => {
        const checked = active?.id === id
        const details = [
          translate(modeNames[profile.themeMode]),
          profile.accentColor,
          profile.backgroundImage
            ? translate('蒙版 {overlay}% · 模糊 {blur}%', {
                overlay: profile.backgroundOverlay,
                blur: profile.backgroundBlur,
              })
            : translate('无背景图'),
        ].join(' · ')
        return (
          <label key={id} title={details} className="group relative min-w-0 cursor-pointer">
            <input
              type="radio"
              name={group}
              className="peer sr-only"
              aria-label={translate(name)}
              aria-description={details}
              checked={checked}
              disabled={disabled || (saving && !checked)}
              onChange={() => onSelect(profile)}
            />
            <span
              className={cn(
                'block rounded-lg ring-offset-card transition-shadow peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring',
                checked
                  ? 'ring-2 ring-ring ring-offset-1'
                  : 'group-hover:ring-1 group-hover:ring-foreground/40'
              )}
            >
              <PresetPreview profile={profile} />
            </span>
            <span className="mt-1.5 flex items-center justify-center gap-1.5 text-xs font-medium">
              <span className="truncate">{translate(name)}</span>
              {checked ? <Check aria-hidden="true" className="size-3.5 shrink-0" /> : null}
            </span>
          </label>
        )
      })}
    </div>
  )
}
