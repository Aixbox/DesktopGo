import { invoke } from '@tauri-apps/api/core'
import { confirm } from '@tauri-apps/plugin-dialog'
import { getCurrentLanguage } from '@/lib/i18n'
import { loadVisibleIcons } from '@/lib/iconLibrary'
import { getSetting, onSettingChange } from '@/lib/settingsStore'
import { useIconStore } from '@/stores/iconStore'
import { ICON_SIZE_CONFIG, type DesktopIcon } from '@/types'

export const deletionMessages = {
  从图标库移除: 'Remove from library',
  '仅移除图标库条目及托管入口，保留源文件。此操作无法撤销。':
    'Remove the library entries and managed launchers only. Keep source files. This cannot be undone.',
  同时处理源文件: 'Also remove source files',
  '从图标库移除以下条目，并尝试将所列源文件或文件夹（含内容）移入回收站。托管入口将被清理，不删除快捷方式指向的程序。此操作无法在应用内撤销。':
    'Remove these library entries and try to recycle the listed source files or folders, including their contents. Managed launchers will be removed, not the programs targeted by shortcuts. This cannot be undone in the app.',
  '删除未完成，请刷新后检查图标和源文件。':
    'Deletion did not finish. Refresh and check the icons and source files.',
}
const text = (key: keyof typeof deletionMessages) =>
  getCurrentLanguage() === 'en' ? deletionMessages[key] : key
const keys = ['deleteIconSourceFile', 'deleteNewFileSource'] as const
export type DeletePolicy = readonly [boolean, boolean]
const policy = async (): Promise<DeletePolicy> =>
  Promise.all([getSetting(keys[0]), getSetting(keys[1])])
const equalPolicy = (a: DeletePolicy, b: DeletePolicy) =>
  a.every((v, i) => typeof v === 'boolean' && v === b[i])
const visible = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
const identity = (icon: DesktopIcon) => {
  return JSON.stringify(
    icon,
    Object.keys(icon)
      .filter(key => key !== 'icon_base64')
      .sort()
  )
}
const sameSelection = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i])
const lifetime = 120_000
let pending = false
let generation = 0
// Invalidated by the launchpad, not by the menu (which closes on selection)
// or by focus loss while the native modal itself owns the focus.
export function invalidateManualDeletion() {
  generation++
}

type Request =
  | { icon: DesktopIcon; displayed: DeletePolicy }
  | { selected: readonly string[]; icons: DesktopIcon[] }

/** Only the two manual launchpad gestures call this. There is deliberately no
 * public store method that can delete the current selection without approval. */
export async function requestManualDeletion(request: Request, onError: (message: string) => void) {
  if (pending) return
  pending = true
  const disposers: Array<() => void> = []
  let writing = false
  try {
    const epoch = generation
    const initial = useIconStore.getState()
    const selected = [...initial.selectedIconKeys]
    const ids = 'icon' in request ? [request.icon.id] : [...request.selected]
    if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !id)) return
    if ('selected' in request && (!initial.selectionMode || !sameSelection(ids, selected))) return
    const wanted = new Set(ids)
    const rows = 'icon' in request ? [request.icon] : request.icons.filter(i => wanted.has(i.id))
    const targets = new Map(rows.map(icon => [icon.id, identity(icon)]))
    if (targets.size !== ids.length || rows.length !== ids.length || rows.some(i => i.hiddenEntry))
      return
    const names = rows.map(i => initial.customNames[i.path] ?? i.name)
    const matches = (icons: DesktopIcon[]) => {
      const seen = new Set<string>()
      for (const icon of icons) {
        if (!wanted.has(icon.id)) continue
        if (seen.has(icon.id) || targets.get(icon.id) !== identity(icon)) return false
        seen.add(icon.id)
      }
      return seen.size === wanted.size
    }
    const expires = Date.now() + lifetime
    let revoked = false
    const current = () => {
      const state = useIconStore.getState()
      return (
        !revoked &&
        epoch === generation &&
        Date.now() < expires &&
        !document.querySelector('[data-layout-preview="true"], [data-plan-preview="true"]') &&
        !state.error &&
        !state.loading &&
        state.selectionMode === initial.selectionMode &&
        sameSelection(state.selectedIconKeys, selected) &&
        matches(state.icons) &&
        rows.every((i, n) => (state.customNames[i.path] ?? i.name) === names[n])
      )
    }
    if (!current()) return
    disposers.push(
      useIconStore.subscribe(() => {
        if (!current()) revoked = true
      })
    )
    for (const key of keys)
      disposers.push(
        await onSettingChange(key, () => {
          revoked = true
        })
      )
    const before = await policy()
    if (!current() || !equalPolicy(before, 'icon' in request ? request.displayed : before)) return
    const groups = [
      { preserveSourceFiles: true, ids: [] as string[], lines: [] as string[] },
      { preserveSourceFiles: false, ids: [] as string[], lines: [] as string[] },
    ]
    rows.forEach((icon, i) => {
      const affected =
        (before[0] || (before[1] && icon.origin === 'new')) &&
        icon.item_type !== 'website' &&
        icon.item_type !== 'special' &&
        !!icon.path
      const group = groups[affected ? 1 : 0]
      group.ids.push(icon.id)
      group.lines.push(
        `• ${visible(names[i])} — ${visible(icon.item_type === 'website' ? icon.id : icon.path || icon.id)}`
      )
    })
    // A policy switch is global to one native request. Never send unapproved
    // sources in the same batch as an explicitly approved recycle operation.
    for (const group of groups) {
      const chunk = group.preserveSourceFiles ? 8 : 1
      for (let i = 0; i < group.lines.length; i += chunk) {
        if (!current()) return
        const message = group.preserveSourceFiles
          ? text('仅移除图标库条目及托管入口，保留源文件。此操作无法撤销。')
          : text(
              '从图标库移除以下条目，并尝试将所列源文件或文件夹（含内容）移入回收站。托管入口将被清理，不删除快捷方式指向的程序。此操作无法在应用内撤销。'
            )
        const answer = await confirm(
          `${message}\n\n${group.lines.slice(i, i + chunk).join('\n')}`,
          {
            title: text(group.preserveSourceFiles ? '从图标库移除' : '同时处理源文件'),
            kind: 'warning',
          }
        )
        if (answer !== true || !current()) return
      }
    }
    // Reload independently: a background refresh may not have reached Zustand.
    const fresh = await loadVisibleIcons(ICON_SIZE_CONFIG[initial.iconSize].logicalSize)
    if (!matches(fresh) || !equalPolicy(before, await policy()) || !current()) return
    writing = true
    const results = await Promise.allSettled(
      groups
        .filter(g => g.ids.length)
        .map(({ ids, preserveSourceFiles }) =>
          invoke<number>('delete_icons', {
            targets: ids.map(id => ({ id })),
            preserveSourceFiles,
          }).then(count => count === ids.length)
        )
    )
    if (results.some(r => r.status !== 'fulfilled' || !r.value))
      onError(text('删除未完成，请刷新后检查图标和源文件。'))
    else if ('selected' in request && current()) useIconStore.getState().clearSelection()
  } catch {
    onError(text('删除未完成，请刷新后检查图标和源文件。'))
  } finally {
    try {
      for (const dispose of disposers) dispose()
      if (writing) await useIconStore.getState().fetchIcons()
    } finally {
      pending = false
    }
  }
}
