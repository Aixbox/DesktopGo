import { invoke } from '@tauri-apps/api/core'
import type { HiddenEntryAppearance } from './hiddenEntryAppearance'
import type { DesktopIcon, IconManagerItem, IconMutationTarget } from '../types'

export const HIDDEN_ENTRY = 'desktopgo-hidden-icons'
export const HIDDEN_PATH = 'desktopgo://hidden-icons'
export const VISIBILITY_CHANGED = 'desktopgo://icon-visibility-changed'

const art =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128"><rect width="64" height="64" rx="14" fill="#345665"/><path d="M22 29V22a10 10 0 1 1 20 0v7" fill="none" stroke="#c3e0e6" stroke-width="5"/><rect x="15" y="26" width="34" height="26" rx="6" fill="#e7f5f7"/><path d="M32 38v5" stroke="#345665" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="37" r="3.5" fill="#345665"/></svg>'
export const HIDDEN_ENTRY_LOCK = 'data:image/svg+xml,' + encodeURIComponent(art)

export function withHiddenEntry(
  icons: DesktopIcon[],
  defaultName: string,
  appearance: HiddenEntryAppearance = {}
): DesktopIcon[] {
  if (icons.some(icon => icon.id === HIDDEN_ENTRY)) return icons
  return [
    ...icons,
    {
      id: HIDDEN_ENTRY,
      name: appearance.name || defaultName,
      path: HIDDEN_PATH,
      target_path: '',
      item_type: 'special',
      origin: 'import',
      icon_base64: appearance.image || HIDDEN_ENTRY_LOCK,
      hiddenEntry: true,
    },
  ]
}

type ExistingPasswordPrompt = 'change' | 'unlock' | 'undo'
type Prompt = 'setup' | 'setupHide' | 'migrate' | ExistingPasswordPrompt
type State = {
  prompt?: Prompt
  migrateFrom?: ExistingPasswordPrompt
  migrated?: boolean
  access?: string
  configured?: boolean
  failed?: boolean
}
type Credentials = { password: string; current?: string; confirmation?: string }

export const PIN_LENGTH = 6

export function isHiddenPin(value: unknown): value is string {
  return typeof value === 'string' && value.length === PIN_LENGTH && !/[^0-9]/.test(value)
}

export function createHiddenAccess(ipc: typeof invoke) {
  // Each WebView owns exactly one flow. A closed view must never accept a late reply.
  let state: State = {}
  let revision = 0
  let pickerAccess: string | undefined
  let pending: ((result: string | null) => void) | undefined
  const listeners = new Set<() => void>()
  function publish(next: State) {
    state = next
    listeners.forEach(listener => listener())
  }
  function finish(result: string | null, next: State) {
    revision++
    pending?.(result)
    pending = undefined
    publish(next)
  }
  function revoke(access?: string) {
    void ipc('lock_hidden_icons', { access }).catch(() => {})
  }
  function lock() {
    pickerAccess = undefined
    if (state.access || state.prompt === 'unlock' || state.prompt === 'undo') revoke(state.access)
    finish(null, { configured: state.configured })
  }
  function passwordChanged() {
    // The change event can arrive just after the successful migration reply.
    // Keep the empty follow-up prompt, but invalidate any verification in flight.
    if (state.migrated) {
      revision++
      revoke()
      return
    }
    if (!state.prompt || state.prompt === 'unlock' || state.prompt === 'undo') lock()
    publish({ ...state, configured: true })
  }
  async function check() {
    const request = revision
    try {
      const configured = await ipc<boolean>('hidden_password_configured')
      if (request !== revision) return
      publish({ ...state, configured, failed: false })
      return configured
    } catch {
      if (request === revision) publish({ ...state, failed: true })
    }
  }
  async function request(intent: 'open' | 'manage' | 'undo') {
    lock()
    const configured = await check()
    if (configured === undefined) return null
    const modes = { manage: 'change', open: 'unlock', undo: 'undo' } as const
    const prompt = configured ? modes[intent] : 'setup'
    publish({ configured, prompt })
    if (prompt === 'undo')
      return new Promise<string | null>(resolve => {
        pending = resolve
      })
    return null
  }
  function toggleMigration() {
    const { prompt, migrateFrom } = state
    if (state.migrated) return
    if (prompt === 'migrate' && migrateFrom) {
      publish({ configured: true, prompt: migrateFrom })
    } else if (prompt === 'change' || prompt === 'unlock' || prompt === 'undo') {
      publish({ configured: true, prompt: 'migrate', migrateFrom: prompt })
    }
  }
  async function submit({ password, current, confirmation }: Credentials) {
    const { prompt, migrateFrom } = state
    if (!prompt) return
    if (!isHiddenPin(password)) throw new Error('hidden_password_format')
    const request = revision
    if (prompt === 'unlock' || prompt === 'undo') {
      const access = await ipc<string>('unlock_hidden_icons', { password })
      if (request !== revision) return revoke(access)
      finish(access, { configured: true, access: prompt === 'unlock' ? access : undefined })
      return
    }
    if (prompt === 'change' && !isHiddenPin(current)) throw new Error('hidden_password_format')
    if (prompt === 'migrate' && (typeof current !== 'string' || !current.trim())) {
      throw new Error('hidden_password_empty')
    }
    if (!isHiddenPin(confirmation)) throw new Error('hidden_password_format')
    if (password !== confirmation) throw new Error('hidden_password_mismatch')
    await ipc('set_hidden_password', {
      password,
      current: prompt === 'change' || prompt === 'migrate' ? current : undefined,
    })
    if (request !== revision) return
    // Changing credentials never grants access or resolves a pending undo.
    if (migrateFrom === 'unlock' || migrateFrom === 'undo') {
      publish({ configured: true, prompt: migrateFrom, migrated: true })
    } else {
      finish('configured', { configured: true })
    }
  }
  async function hide(targets: IconMutationTarget[]) {
    const request = revision
    try {
      return await ipc<number>('hide_icons', { targets })
    } catch (error) {
      if (error !== 'hidden_password_required') throw error
      if (request !== revision) return null
      lock()
      publish({ configured: false, prompt: 'setupHide' })
      const confirmed = await new Promise<string | null>(resolve => {
        pending = resolve
      })
      return confirmed ? ipc<number>('hide_icons', { targets }) : null
    }
  }
  async function undoHide(targets: IconMutationTarget[]) {
    // A toast can outlive the settings panel that created it.
    if (!listeners.size) return null
    const access = await request('undo')
    if (!access) return null
    try {
      return await ipc<number>('unhide_icons', { targets, access })
    } finally {
      revoke(access)
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => state,
    onBlur() {
      if (!pickerAccess) lock()
    },
    async pickFile<T>(access: string, open: () => Promise<T>, focused: () => Promise<boolean>) {
      if (access !== state.access || pickerAccess) throw new Error('hidden_icons_locked')
      pickerAccess = access
      let result: T
      try {
        result = await open()
      } finally {
        // Native modal pickers temporarily take focus from their owner. Every other
        // lock signal (window hidden, password change, etc.) still takes effect.
        if (pickerAccess === access) {
          pickerAccess = undefined
          if (!(await focused().catch(() => false)) && state.access === access) lock()
        }
      }
      if (state.access !== access) throw new Error('hidden_icons_locked')
      return result
    },
    lock,
    check,
    passwordChanged,
    request,
    toggleMigration,
    submit,
    hide,
    async list(access?: string, iconSize = 48) {
      const items = await ipc<IconManagerItem[]>('get_icon_manager_items', { iconSize, access })
      return items.filter(item => item.hidden === Boolean(access))
    },
    mutate(type: 'hide' | 'unhide' | 'delete', targets: IconMutationTarget[], access?: string) {
      if (type === 'hide') return hide(targets)
      if (type === 'unhide' && !access) return undoHide(targets)
      return ipc<number>(type === 'unhide' ? 'unhide_icons' : 'delete_icons', { targets, access })
    },
  }
}

export const hiddenIcons = createHiddenAccess(invoke)
