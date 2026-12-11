import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { formControlFocusClassName } from '@/components/ui/inputStyles'
import {
  getVisibleScrubberTickPercentages,
  haveSameTickPercentages,
} from '@/components/ui/scrubberTickVisibility'

interface SettingGroupProps {
  title?: string
  children: ReactNode
}

const SettingGroupContext = createContext(false)

export function SettingGroup({ title, children }: SettingGroupProps) {
  return (
    <div className="space-y-2.5">
      {title ? <h3 className="text-sm font-medium text-muted-foreground">{title}</h3> : null}
      <SettingGroupContext.Provider value={true}>
        <div className="divide-y divide-border/70 overflow-hidden rounded-card border border-border/80 bg-card">
          {children}
        </div>
      </SettingGroupContext.Provider>
    </div>
  )
}

interface SettingCardProps {
  label: string
  desc?: string
  settingId?: string
  children: ReactNode
}

export function SettingCard({ label, desc, settingId, children }: SettingCardProps) {
  const grouped = useContext(SettingGroupContext)

  return (
    <div
      data-setting-id={settingId}
      className={
        grouped
          ? 'space-y-3 px-4 py-3.5'
          : 'space-y-3 rounded-card border border-border/80 bg-card p-4'
      }
    >
      <div className="space-y-1">
        <h4 className="text-sm font-medium text-foreground">{label}</h4>
        {desc ? <p className="text-xs leading-5 text-muted-foreground">{desc}</p> : null}
      </div>
      {children}
    </div>
  )
}

interface SwitchButtonProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}

export function SwitchButton({ checked, onChange, disabled = false }: SwitchButtonProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled}
      disabled={disabled}
      onClick={() => {
        if (disabled) return
        onChange(!checked)
      }}
      className={`relative inline-flex h-7 w-12 shrink-0 rounded-full border transition-colors duration-200 ${
        checked ? 'border-primary bg-primary' : 'border-border bg-zinc-500/30'
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${
        disabled ? '' : 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35'
      }`}
    >
      <span
        className={`absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full transition-transform duration-200 ${
          checked ? 'bg-primary-foreground' : 'bg-white'
        } ${checked ? 'translate-x-6' : 'translate-x-1'}`}
      />
    </button>
  )
}

interface ToggleRowProps {
  title: string
  description: string
  settingId?: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export function ToggleRow({
  title,
  description,
  settingId,
  checked,
  onChange,
  disabled = false,
}: ToggleRowProps) {
  const grouped = useContext(SettingGroupContext)

  return (
    <div
      data-setting-id={settingId}
      className={`flex min-h-20 items-center justify-between gap-4 px-4 py-3.5 ${
        grouped ? '' : 'rounded-card border border-border/80 bg-card'
      }`}
    >
      <div className="min-w-0 space-y-1">
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">
        <SwitchButton checked={checked} onChange={onChange} disabled={disabled} />
      </div>
    </div>
  )
}

interface OptionButtonProps {
  label: string
  selected: boolean
  onClick: () => void
}

export function OptionButton({ label, selected, onClick }: OptionButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap rounded-button border px-3 py-2 text-sm transition-all duration-150 cursor-pointer ${
        selected ? 'setting-option-selected' : 'setting-option-default'
      }`}
    >
      {label}
    </button>
  )
}

export interface SegmentedControlOption<Value extends string> {
  label: string
  value: Value
  icon?: ReactNode
}

interface SegmentedControlProps<Value extends string> {
  options: readonly SegmentedControlOption<Value>[]
  value: Value
  onChange: (value: Value) => void
  ariaLabel: string
}

export function SegmentedControl<Value extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: SegmentedControlProps<Value>) {
  const selectedIndex = Math.max(
    0,
    options.findIndex(option => option.value === value)
  )

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + options.length) % options.length
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % options.length
    }
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = options.length - 1
    if (nextIndex === null || nextIndex === index) return

    event.preventDefault()
    onChange(options[nextIndex].value)
    const buttons =
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    buttons?.[nextIndex]?.focus()
  }

  return (
    <div className="segmented-control" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === selectedIndex ? 0 : -1}
            data-selected={selected}
            className={`segmented-control-option ${
              selected ? 'segmented-control-option-selected' : 'segmented-control-option-default'
            }`}
            onClick={() => onChange(option.value)}
            onKeyDown={event => handleKeyDown(event, index)}
          >
            {option.icon ? (
              <span className="segmented-control-option-icon">{option.icon}</span>
            ) : null}
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

interface RangeControlProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  valueLabel: string
  disabled?: boolean
  onChange: (value: number) => void
}

export function RangeControl({
  label,
  value,
  min,
  max,
  step = 1,
  valueLabel,
  disabled = false,
  onChange,
}: RangeControlProps) {
  return (
    <Scrubber
      label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      valueLabel={valueLabel}
      disabled={disabled}
      onChange={onChange}
    />
  )
}

interface ScrubberProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  valueLabel: string
  disabled: boolean
  onChange: (value: number) => void
}

function Scrubber({ label, value, min, max, step, valueLabel, disabled, onChange }: ScrubberProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const labelRef = useRef<HTMLDivElement>(null)
  const valueRef = useRef<HTMLDivElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [visibleTickPercentages, setVisibleTickPercentages] = useState<number[]>([])
  const rangeSpan = max - min
  const normalizedValue = alignRangeValue(value, min, max, step)
  const progress = getRangeProgress(normalizedValue, min, max)

  useLayoutEffect(() => {
    const track = trackRef.current
    const labelElement = labelRef.current
    const valueElement = valueRef.current
    if (!track || !labelElement || !valueElement) return

    const syncVisibleTicks = () => {
      const trackRect = track.getBoundingClientRect()
      const labelRect = labelElement.getBoundingClientRect()
      const valueRect = valueElement.getBoundingClientRect()
      const next = getVisibleScrubberTickPercentages({
        trackWidth: trackRect.width,
        labelLeft: labelRect.left - trackRect.left,
        labelRight: labelRect.right - trackRect.left,
        valueLeft: valueRect.left - trackRect.left,
        valueRight: valueRect.right - trackRect.left,
      })

      setVisibleTickPercentages(current =>
        haveSameTickPercentages(current, next) ? current : next
      )
    }

    syncVisibleTicks()

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncVisibleTicks)
    resizeObserver?.observe(track)
    resizeObserver?.observe(labelElement)
    resizeObserver?.observe(valueElement)

    return () => {
      resizeObserver?.disconnect()
    }
  }, [label, valueLabel])

  const commitPointerValue = useCallback(
    (clientX: number) => {
      const track = trackRef.current
      if (!track || !Number.isFinite(rangeSpan) || rangeSpan <= 0) return
      const bounds = track.getBoundingClientRect()
      if (bounds.width <= 0) return
      const ratio = Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width))
      onChange(alignRangeValue(min + ratio * rangeSpan, min, max, step))
    },
    [max, min, onChange, rangeSpan, step]
  )

  const commitKeyboardValue = useCallback(
    (nextValue: number) => onChange(alignRangeValue(nextValue, min, max, step)),
    [max, min, onChange, step]
  )

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const safeStep = Number.isFinite(step) && step > 0 ? step : 1
    const pageStep = Math.max(safeStep, rangeSpan / 10)
    let nextValue: number | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      nextValue = normalizedValue - safeStep
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      nextValue = normalizedValue + safeStep
    if (event.key === 'PageDown') nextValue = normalizedValue - pageStep
    if (event.key === 'PageUp') nextValue = normalizedValue + pageStep
    if (event.key === 'Home') nextValue = min
    if (event.key === 'End') nextValue = max
    if (nextValue === null) return
    event.preventDefault()
    commitKeyboardValue(nextValue)
  }

  return (
    <div className={`scrubber ${disabled ? 'opacity-50' : ''}`}>
      <div
        ref={trackRef}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={normalizedValue}
        aria-valuetext={valueLabel}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        data-dragging={isDragging}
        data-disabled={disabled}
        data-active={isDragging}
        className={`scrubber-track ${formControlFocusClassName}`}
        onKeyDown={handleKeyDown}
        onPointerDown={event => {
          if (disabled) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setIsDragging(true)
          commitPointerValue(event.clientX)
        }}
        onPointerMove={event => {
          if (isDragging) commitPointerValue(event.clientX)
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          setIsDragging(false)
        }}
        onPointerCancel={() => setIsDragging(false)}
      >
        <div className="scrubber-fill" style={{ width: `${progress}%` }} />
        <div className="scrubber-ticks" aria-hidden="true">
          {visibleTickPercentages.map(percentage => (
            <span key={percentage} className="scrubber-tick" style={{ left: `${percentage}%` }} />
          ))}
        </div>
        <div className="scrubber-thumb-wrapper" style={{ left: `${progress}%` }}>
          <div className="scrubber-thumb" />
        </div>
        <div ref={labelRef} className="scrubber-label">
          {label}
        </div>
        <div ref={valueRef} className="scrubber-value">
          {valueLabel}
        </div>
      </div>
    </div>
  )
}

function getRangeProgress(value: number, min: number, max: number) {
  const rangeSpan = max - min
  if (!Number.isFinite(value) || !Number.isFinite(rangeSpan) || rangeSpan <= 0) return 0
  return Math.min(100, Math.max(0, ((value - min) / rangeSpan) * 100))
}

function alignRangeValue(value: number, min: number, max: number, step: number) {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  const stepped = min + Math.round((value - min) / safeStep) * safeStep
  const clamped = Math.min(max, Math.max(min, stepped))
  return Number.isFinite(clamped) ? Number(clamped.toFixed(10)) : min
}
