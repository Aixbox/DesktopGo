import { normalizeIconColor, type IconColorId } from './iconColors'
import type { TextIconColor } from './textIconColor'

// Only presentation belongs in settings. The destination and identity are fixed.
export interface HiddenEntryAppearance {
  name?: string
  image?: string
  artwork?: string
  color?: IconColorId
  text?: string
  textColor?: TextIconColor
}

function isEntryImage(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length <= 2_000_000 &&
    /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(value)
  )
}

export function isHiddenEntryAppearance(value: unknown): value is HiddenEntryAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { name, image, artwork, color, text, textColor } = value as HiddenEntryAppearance
  return (
    (name === undefined || (typeof name === 'string' && name.length <= 64 && !!name.trim())) &&
    (image === undefined || isEntryImage(image)) &&
    (artwork === undefined || isEntryImage(artwork)) &&
    (color === undefined || color === normalizeIconColor(color)) &&
    (text === undefined || (typeof text === 'string' && Array.from(text).length <= 6)) &&
    (textColor === undefined || textColor === 'black' || textColor === 'white')
  )
}
