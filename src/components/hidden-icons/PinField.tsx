import { useState } from 'react'
import { isHiddenPin, PIN_LENGTH } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type Props = {
  name: string
  label: string
  readOnly: boolean
  invalid: boolean
  onEdit: (invalid: boolean) => void
}

export function PinField({ name, label, readOnly, invalid, onEdit }: Props) {
  // Keep the password in the native input. Only lengths and selection drive the cells.
  const [{ length, start, end }, setCells] = useState({ length: 0, start: 0, end: 0 })
  function syncCells(input: HTMLInputElement) {
    setCells({
      length: input.value.length,
      start: input.selectionStart ?? 0,
      end: input.selectionEnd ?? 0,
    })
  }
  function update(input: HTMLInputElement, rejected: boolean) {
    if (rejected) input.value = ''
    syncCells(input)
    onEdit(rejected)
  }
  return (
    <label className="block space-y-1.5 text-sm font-medium">
      <span>{translate(label)}</span>
      <span className="group/pin relative block">
        <input
          className="absolute inset-0 z-10 size-full min-w-0 cursor-text opacity-0"
          type="password"
          name={name}
          inputMode="numeric"
          pattern="[0-9]{6}"
          required
          readOnly={readOnly}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'hidden-password-error' : 'six-digit-hint'}
          onSelect={event => syncCells(event.currentTarget)}
          onClick={event => {
            const input = event.currentTarget
            const { left, width } = input.getBoundingClientRect()
            const slot = Math.floor(((event.clientX - left) / width) * PIN_LENGTH)
            const index = Math.min(length, Math.max(0, slot))
            input.setSelectionRange(index, Math.min(length, index + 1))
            syncCells(input)
          }}
          onPaste={event => {
            // Validate before the browser can strip line breaks or truncate a paste.
            event.preventDefault()
            if (readOnly) return
            const pasted = event.clipboardData.getData('text/plain')
            const input = event.currentTarget
            const valid = isHiddenPin(pasted)
            if (valid) input.value = pasted
            update(input, !valid)
          }}
          onDrop={event => event.preventDefault()}
          onChange={event => {
            const input = event.currentTarget
            update(input, input.value.length > PIN_LENGTH || /[^0-9]/.test(input.value))
          }}
        />
        <span aria-hidden="true" className="grid grid-cols-6 gap-[clamp(4px,2vw,8px)]">
          {Array.from({ length: PIN_LENGTH }, (_, index) => {
            const filled = index < length
            const active =
              start === end
                ? index === Math.min(start, PIN_LENGTH - 1)
                : index >= start && index < end
            return (
              <span
                key={index}
                className={cn(
                  'grid h-11 place-items-center rounded-md border border-input bg-background motion-safe:transition-colors',
                  filled && 'bg-primary/5',
                  active &&
                    'group-focus-within/pin:border-primary group-focus-within/pin:ring-2 group-focus-within/pin:ring-ring/45',
                  invalid &&
                    'border-destructive/70 group-focus-within/pin:border-destructive group-focus-within/pin:ring-destructive/20'
                )}
              >
                {filled ? (
                  <span className="size-2.5 rounded-full bg-foreground" />
                ) : active ? (
                  <span className="hidden h-4 w-0.5 rounded-full bg-primary group-focus-within/pin:block" />
                ) : null}
              </span>
            )
          })}
        </span>
      </span>
    </label>
  )
}
