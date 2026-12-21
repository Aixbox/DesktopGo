import type { IconColorId } from '../../lib/textIcon'
import { normalizeIconColor } from '../../lib/iconColors'
import { resolveTextIconColor, type TextIconColor } from '../../lib/textIconColor'
import { isWebsiteTarget } from '../../lib/websiteIcon'
import type { DesktopIcon } from '../../types'

export type AddIconKind = 'app' | 'website'
export type IconSource = 'target' | 'custom' | 'text'
export type IconChoice = IconSource | 'current'

export function getIconEditTarget(
  icon: Pick<DesktopIcon, 'item_type' | 'is_direct_shortcut' | 'path' | 'target_path'>
) {
  return icon.item_type === 'shortcut' && icon.is_direct_shortcut
    ? icon.path
    : icon.target_path || icon.path
}

export const DEFAULT_TEXT_ICON_TEXT = 'D'
export const DEFAULT_TEXT_ICON_COLOR: IconColorId = 'ocean'

export interface AddIconDialogDraft {
  entryKind?: AddIconKind
  displayName: string
  /** 外部拖入草稿用此字段区分自动名称与手动编辑的标题。 */
  displayNameCustomized?: boolean
  targetPath: string
  launchArguments: string
  workingDirectory: string
  customIconPath: string
  websiteIconBase64?: string
  generatedIconBase64?: string
  /** 仅供编辑会话展示和还原，不作为新的持久化图标来源。 */
  currentIconBase64?: string
  /** 编辑草稿中的透明图像层，用于再次裁剪、换色和取色。 */
  iconArtworkBase64?: string
  iconSource?: IconSource
  iconColor?: IconColorId
  iconText?: string
  /** 自动文字的草稿重开后继续跟随名称，旧文字图标默认保留原文。 */
  iconTextCustomized?: boolean
  iconTextColor?: TextIconColor
}

export interface AddIconDialogInitialState {
  entryKind: AddIconKind
  name: string
  targetPath: string
  launchArguments: string
  workingDirectory: string
  customIconPath: string
  selectedIconSource: IconChoice
  currentIconPreview: string
  iconColor: IconColorId
  iconText: string
  iconTextCustomized: boolean
  iconTextColor: TextIconColor
  editedTextIconPreview: string
  targetPreview: string
  targetPreviewLoading: boolean
  customPreview: string
  customPreviewLoading: boolean
  websitePreview: string
  websitePreviews: string[]
  websitePreviewResolved: boolean
}

export function createAddIconDialogInitialState(
  draft: AddIconDialogDraft | null
): AddIconDialogInitialState {
  if (!draft) {
    return {
      entryKind: 'app',
      name: '',
      targetPath: '',
      launchArguments: '',
      workingDirectory: '',
      customIconPath: '',
      selectedIconSource: 'text',
      currentIconPreview: '',
      iconColor: DEFAULT_TEXT_ICON_COLOR,
      iconText: DEFAULT_TEXT_ICON_TEXT,
      iconTextCustomized: false,
      iconTextColor: 'black',
      editedTextIconPreview: '',
      targetPreview: '',
      targetPreviewLoading: false,
      customPreview: '',
      customPreviewLoading: false,
      websitePreview: '',
      websitePreviews: [],
      websitePreviewResolved: false,
    }
  }

  const entryKind = draft.entryKind ?? (isWebsiteTarget(draft.targetPath) ? 'website' : 'app')
  const selectedIconSource = resolveDraftIconSource(draft)
  const currentIconPreview = draft.currentIconBase64 ?? ''
  const generatedPreview = draft.generatedIconBase64 ?? ''
  const targetPreview =
    entryKind === 'app' && selectedIconSource === 'target' && !currentIconPreview
      ? generatedPreview
      : ''
  const customPreview = selectedIconSource === 'custom' ? generatedPreview : ''
  const websitePreview = draft.websiteIconBase64 ?? ''

  return {
    entryKind,
    name: draft.displayNameCustomized === false ? '' : draft.displayName,
    targetPath: draft.targetPath,
    launchArguments: draft.launchArguments,
    workingDirectory: draft.workingDirectory,
    customIconPath: draft.customIconPath,
    selectedIconSource: currentIconPreview ? 'current' : selectedIconSource,
    currentIconPreview,
    iconColor: normalizeIconColor(draft.iconColor),
    iconText: draft.iconText ?? '',
    iconTextCustomized:
      draft.iconTextCustomized ?? (selectedIconSource === 'text' || Boolean(draft.iconText)),
    iconTextColor: resolveTextIconColor(draft.iconTextColor, draft.iconColor),
    editedTextIconPreview:
      selectedIconSource === 'text' ? draft.iconArtworkBase64 || generatedPreview : '',
    targetPreview,
    targetPreviewLoading: entryKind === 'app' && Boolean(draft.targetPath.trim()) && !targetPreview,
    customPreview,
    customPreviewLoading: Boolean(draft.customIconPath.trim()) && !customPreview,
    websitePreview,
    websitePreviews: websitePreview ? [websitePreview] : [],
    websitePreviewResolved: Boolean(websitePreview),
  }
}

export function resolveDraftIconSource(draft: AddIconDialogDraft): IconSource {
  return (
    draft.iconSource ??
    (draft.generatedIconBase64 ? 'text' : draft.customIconPath ? 'custom' : 'target')
  )
}
