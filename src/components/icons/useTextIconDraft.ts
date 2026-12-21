import { useMemo, useState } from 'react'
import { createTextIconDataUri, normalizeTextIconText } from '../../lib/textIcon'
import type { TextIconColor } from '../../lib/textIconColor'
import { DEFAULT_TEXT_ICON_TEXT, type AddIconDialogInitialState } from './addIconDialogState'

/** 管理文字图标的文本、前景色和裁剪预览，编辑内容时重新生成图片。 */
export function useTextIconDraft(
  initial: Pick<
    AddIconDialogInitialState,
    'iconText' | 'iconTextCustomized' | 'iconTextColor' | 'editedTextIconPreview'
  >,
  effectiveName: string
) {
  // null 跟随显示名称，空字符串保留用户主动清空的输入。
  const initialText = initial.iconTextCustomized ? initial.iconText : null
  const [customText, setCustomText] = useState(initialText)
  const iconText = customText ?? (normalizeTextIconText(effectiveName) || DEFAULT_TEXT_ICON_TEXT)
  const [iconTextColor, setIconTextColor] = useState(initial.iconTextColor)
  // 裁剪和换色缓存只对应当时的文字，名称变化后应重新生成预览。
  const initialPreview = { text: initial.iconText, source: initial.editedTextIconPreview }
  const [editedPreview, setEditedPreview] = useState(initialPreview)
  const editedTextIconPreview = editedPreview.text === iconText ? editedPreview.source : ''
  const setEditedTextIconPreview = (source: string) => setEditedPreview({ text: iconText, source })
  const textIconPreview = useMemo(
    () =>
      editedTextIconPreview || createTextIconDataUri(iconText, 'none', 256, iconTextColor, false),
    [editedTextIconPreview, iconText, iconTextColor]
  )

  const changeText = (text: string) => {
    setEditedTextIconPreview('')
    setCustomText(normalizeTextIconText(text))
  }
  const changeTextColor = (color: TextIconColor) => {
    setEditedTextIconPreview('')
    setIconTextColor(color)
  }
  const reset = () => {
    setCustomText(null)
    setIconTextColor('black')
    setEditedTextIconPreview('')
  }
  const restore = () => {
    setCustomText(initialText)
    setIconTextColor(initial.iconTextColor)
    setEditedPreview(initialPreview)
  }

  return {
    iconText,
    iconTextCustomized: customText !== null,
    iconTextColor,
    textIconPreview,
    setEditedTextIconPreview,
    changeText,
    changeTextColor,
    reset,
    restore,
  }
}
