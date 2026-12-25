import type { SettingValueMap } from '../../../lib/settingsStore'

// A committed React render owns these values. Unmounting must not leave a stale
// acknowledgement for the next launchpad instance.
type Entries = Partial<Pick<SettingValueMap, 'drawerModeEnabled' | 'showHiddenIconsEntry'>>
let entries: Entries | undefined
export function publishEntries(next: Entries) {
  entries = next
  return () => {
    if (entries === next) entries = undefined
  }
}
export const currentEntries = () => entries

type Policies = Pick<SettingValueMap, 'launchpadOpenFocusTarget' | 'autoExtractThemeColor'>
let policies: Partial<Policies> | undefined
export function mountPolicies() {
  const owner: Partial<Policies> = {}
  policies = owner
  return {
    accept<K extends keyof Policies>(key: K, value: Policies[K]) {
      if (policies === owner) owner[key] = value
    },
    dispose() {
      if (policies === owner) policies = undefined
    },
  }
}
export function openFocusPolicy() {
  return policies?.launchpadOpenFocusTarget
}
export function automaticColorPolicy() {
  return policies?.autoExtractThemeColor
}
