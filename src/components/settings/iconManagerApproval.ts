import { useLayoutEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { hiddenIcons } from '../../lib/hiddenIcons'
import type { IconManagerItem, InvalidIconEntry } from '../../types'
import {
  parsePersistedLayoutStrict,
  readLayoutPayload,
  resetLayoutsIfCurrent,
} from '../icon-grid/services/layoutStore'
import { resetRevision } from '../icon-grid/services/layoutCommit'

// A native dialog owns the focus temporarily. Do not treat loss of focus as
// approval, or hold a hidden grant if focus doesn't return to this window.
async function focused() {
  if (document.hidden) return false
  if (document.hasFocus() || (await getCurrentWindow().isFocused())) return true
  await new Promise(resolve => setTimeout(resolve, 100))
  return !document.hidden && (document.hasFocus() || getCurrentWindow().isFocused())
}
const desktop = {
  access: hiddenIcons,
  visible: () => !document.hidden,
  now: Date.now,
  focused,
  ask: async (message: string): Promise<unknown> => window.confirm(message),
}

interface Approval<T> {
  access?: string
  message: string
  read: () => Promise<T | null>
  commit: (snapshot: T) => Promise<void>
  stale?: () => Promise<void>
}

/** One pending prompt per view. Replacing a selection (even A → B → A), a
 * reload, closing the view or losing access invalidates the captured ticket. */
export function createManagerApproval(port = desktop) {
  let epoch = 0
  let pending = false
  const invalidate = () => {
    epoch++
  }
  async function run<T>({ access, message, read, commit, stale }: Approval<T>) {
    if (pending) return
    const ticket = epoch
    const deadline = port.now() + 120_000
    const current = () =>
      ticket === epoch &&
      port.now() < deadline &&
      port.visible() &&
      port.access.snapshot().access === access &&
      !port.access.snapshot().prompt
    if (!current()) return
    pending = true
    const unsubscribe = port.access.subscribe(() => {
      if (!current()) invalidate()
    })
    try {
      let before: T | null
      try {
        before = await read()
        if (!current()) return
        if (before === null) return stale?.()
        const baseline = JSON.stringify(before)
        const ask = () => port.ask(message)
        const answer = access ? await port.access.pickFile(access, ask, port.focused) : await ask()
        if (answer !== true || !current()) return
        const after = await read()
        if (!current()) return
        if (after === null || JSON.stringify(after) !== baseline) return stale?.()
      } catch {
        // An unavailable dialog, lost grant or failed validation is not consent.
        if (current()) return stale?.()
        return
      }
      // No await between the last guard and dispatching the actual command.
      await commit(before)
    } finally {
      unsubscribe()
      pending = false
    }
  }
  return { run, invalidate }
}
export type ManagerApproval = ReturnType<typeof createManagerApproval>

export function useManagerApproval(identity: object) {
  const [approval] = useState(() => createManagerApproval())
  useLayoutEffect(() => {
    const changed = () => {
      if (document.hidden) approval.invalidate()
    }
    document.addEventListener('visibilitychange', changed)
    window.addEventListener('pagehide', approval.invalidate)
    return () => {
      approval.invalidate()
      window.removeEventListener('pagehide', approval.invalidate)
      document.removeEventListener('visibilitychange', changed)
    }
  }, [approval, identity])
  return approval
}

/** Only a fingerprint, never an ordinary manager query that can repair caches. */
export async function publicLibraryVersion() {
  const data = await invoke<{ managed_versions?: Record<string, string> }>('get_icons', {
    iconSize: 48,
    managedVersions: { purpose: 'baseline' },
  })
  const version = data.managed_versions?.['']
  return version && /^[a-f0-9]{64}$/.test(version) ? version : null
}

// The normal UI query can initialize a library or refresh thumbnails. Retry a
// read once if it changed the version itself; never pair stale rows with a new stamp.
export async function loadManagerView(access?: string) {
  if (access) return { icons: await hiddenIcons.list(access), version: null }
  let before = await publicLibraryVersion().catch(() => null)
  for (let attempt = 0; ; attempt++) {
    const icons = await hiddenIcons.list()
    const version = await publicLibraryVersion().catch(() => null)
    if (version === before) return { icons, version }
    if (attempt) return { icons, version: null }
    before = version
  }
}

export async function checkLibrary(
  access: string | undefined,
  icons: IconManagerItem[],
  version: string | null
) {
  if (!access) return version && version === (await publicLibraryVersion()) ? version : null
  if (hiddenIcons.snapshot().access !== access) return null
  try {
    const live = await hiddenIcons.list(access)
    return hiddenIcons.snapshot().access === access &&
      JSON.stringify(live) === JSON.stringify(icons)
      ? true
      : null
  } catch {
    // Native revocation can precede the password-change event in this view.
    if (hiddenIcons.snapshot().access === access) hiddenIcons.lock()
    return null
  }
}

export async function checkInvalidScan(scan: InvalidIconEntry[], version: string | null) {
  if (!version || hiddenIcons.snapshot().access || version !== (await publicLibraryVersion()))
    return null
  const current = await invoke<InvalidIconEntry[]>('scan_invalid_icons')
  if (current.some(item => item.hidden) || JSON.stringify(current) !== JSON.stringify(scan))
    return null
  return version === (await publicLibraryVersion()) ? version : null
}

const modes = ['paged', 'scroll'] as const
export async function readResetBaseline() {
  return Promise.all(
    modes.map(async scope => {
      const raw = await readLayoutPayload(scope)
      if (raw !== null) resetRevision(parsePersistedLayoutStrict(raw, scope))
      return { scope, raw }
    })
  )
}
export const resetApprovedLayouts = resetLayoutsIfCurrent
