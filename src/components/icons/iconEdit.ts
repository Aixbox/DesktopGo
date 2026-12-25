import { invoke } from '@tauri-apps/api/core'
import type { DesktopIcon } from '../../types'
import { getIconEditTarget, type AddIconDialogDraft } from './addIconDialogState'

export async function loadIconEditDraft(
  icon: DesktopIcon,
  displayName = icon.name,
  access?: string
): Promise<AddIconDialogDraft> {
  const canonicalSource = await invoke<string>('get_icon_edit_source', {
    id: icon.id,
    access,
  }).catch(error => {
    // A rejected hidden read must never fall back to potentially stale list data.
    if (access) throw error
    return ''
  })
  return buildIconEditDraft(icon, canonicalSource, displayName)
}

/** Pure mapping for callers that already read the canonical artwork under the same lock. */
export function buildIconEditDraft(
  icon: DesktopIcon,
  canonicalSource: string,
  displayName = icon.name
): AddIconDialogDraft {
  const iconSource = icon.icon_source ?? (icon.custom_icon_path ? 'custom' : 'target')
  // Display URLs are not editable data. Never persist a thumbnail as the original.
  const original =
    canonicalSource || (icon.icon_base64.startsWith('data:image/') ? icon.icon_base64 : '')
  const isWebsiteTarget = icon.item_type === 'website' && iconSource === 'target'
  return {
    entryKind: icon.item_type === 'website' ? 'website' : 'app',
    displayName,
    targetPath: getIconEditTarget(icon),
    launchArguments: icon.launch_arguments ?? '',
    workingDirectory: icon.working_directory ?? '',
    customIconPath: icon.custom_icon_path ?? '',
    websiteIconBase64: isWebsiteTarget ? original : '',
    generatedIconBase64: isWebsiteTarget ? '' : canonicalSource,
    currentIconBase64: original,
    iconSource,
    iconColor: icon.icon_color ?? 'none',
    iconText: icon.icon_text ?? '',
    iconTextColor: icon.icon_text_color || undefined,
  }
}

export function saveIconEdit(id: string, draft: AddIconDialogDraft, access?: string) {
  return invoke<void>('update_icon_entry', {
    access,
    input: {
      id,
      displayName: draft.displayName,
      targetPath: draft.targetPath,
      launchArguments: draft.launchArguments,
      workingDirectory: draft.workingDirectory,
      customIconPath: draft.customIconPath,
      websiteIconBase64: draft.websiteIconBase64 ?? '',
      generatedIconBase64: draft.generatedIconBase64 ?? '',
      iconSource: draft.iconSource ?? 'target',
      iconColor: draft.iconColor ?? 'none',
      iconText: draft.iconText ?? '',
      iconTextColor: draft.iconTextColor ?? '',
    },
  })
}
