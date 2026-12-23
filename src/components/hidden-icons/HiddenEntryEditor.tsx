import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openPathPicker } from '@/lib/pathPicker'
import { X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { HIDDEN_ENTRY_LOCK } from '@/lib/hiddenIcons'
import type { HiddenEntryAppearance } from '@/lib/hiddenEntryAppearance'
import { setSetting } from '@/lib/settingsStore'
import { createColoredIconDataUri, pickRandomIconColor, type IconColorId } from '@/lib/textIcon'
import { ICON_CROP_OUTPUT_SIZE, type CropCornerRadii } from '@/lib/imageCrop'
import {
  AddIconAppearanceFields,
  AddIconFormActions,
  AddIconFormRow,
  type IconCropEditorTarget,
} from '../icons/AddIconFormSections'
import type { IconChoice } from '../icons/addIconDialogState'
import { IconCropDialog, type IconCropResult } from '../icons/IconCropDialog'
import { useTextIconDraft } from '../icons/useTextIconDraft'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { NativeScrollArea } from '../ui/native-scroll-area'
import { useToast } from '../ui/toast'

// The store receives only bounded artwork, never the chosen file path or its full contents.
async function entryArtwork(source: string) {
  const image = new Image()
  image.src = source
  await image.decode()
  const scale = Math.min(
    1,
    ICON_CROP_OUTPUT_SIZE / Math.max(image.naturalWidth, image.naturalHeight)
  )
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Image canvas unavailable')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

type Props = { initial: HiddenEntryAppearance; onClose: () => void }

export default function HiddenEntryEditor({ initial, onClose }: Props) {
  const toast = useToast()
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const nameId = useId()
  const textId = useId()
  const titleId = useId()
  const defaultName = translate('隐藏图标')
  const [name, setName] = useState(initial.name ?? defaultName)
  const [choice, setChoice] = useState<IconChoice>('current')
  const [color, setColor] = useState<IconColorId>(initial.color ?? 'none')
  const current = initial.image ?? HIDDEN_ENTRY_LOCK
  const artwork = initial.artwork ?? current
  const text = useTextIconDraft(
    {
      iconText: initial.text ?? '',
      iconTextCustomized: initial.text !== undefined,
      iconTextColor: initial.textColor ?? 'black',
      editedTextIconPreview: initial.text !== undefined ? artwork : '',
    },
    name.trim() || defaultName
  )
  const [custom, setCustom] = useState(initial.image && initial.text === undefined ? artwork : '')
  const [target, setTarget] = useState(HIDDEN_ENTRY_LOCK)
  const [crop, setCrop] = useState<IconCropEditorTarget | null>(null)
  const [corners, setCorners] = useState(new Map<string, CropCornerRadii>())
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = picking || saving
  const [error, setError] = useState('')
  const selected = { current: artwork, target, custom, text: text.textIconPreview }[choice]

  useLayoutEffect(() => {
    if (!dialog) return
    dialog.showModal()
    nameInput.current?.focus()
    return () => dialog.close()
  }, [dialog])

  function select(next: IconChoice) {
    setChoice(next)
    if (next === 'current') {
      setColor(initial.color ?? 'none')
      text.restore()
    } else if (next === 'text' && choice !== 'text' && color === 'none') {
      setColor(pickRandomIconColor())
    }
  }

  async function pick() {
    setPicking(true)
    setError('')
    try {
      const path = await openPathPicker({
        multiple: false,
        directory: false,
        title: translate('选择自定义图标'),
        filters: [
          {
            name: translate('图标文件'),
            extensions: ['ico', 'png', 'jpg', 'jpeg', 'bmp', 'webp', 'exe', 'dll'],
          },
        ],
      })
      if (!path) return
      const source = await invoke<string>('get_custom_icon_source', { path })
      if (!source) throw new Error('No icon')
      setCustom(source)
      setChoice('custom')
    } catch {
      setError(translate('未能从自定义文件提取图标，请重新选择。'))
    } finally {
      setPicking(false)
    }
  }

  function applyCrop({ dataUri, cornerRadii, colorId }: IconCropResult) {
    if (!crop || crop.kind === 'website') return
    if (crop.kind === 'text') text.setEditedTextIconPreview(dataUri)
    else if (crop.kind === 'custom') setCustom(dataUri)
    else setTarget(dataUri)
    setCorners(previous => new Map(previous).set(dataUri, cornerRadii))
    setChoice(crop.kind)
    setColor(colorId)
    setCrop(null)
  }

  async function appearance(): Promise<HiddenEntryAppearance> {
    if (choice === 'current' && color === (initial.color ?? 'none')) return { ...initial }
    if (selected === HIDDEN_ENTRY_LOCK && color === 'none') return {}
    const layer = await entryArtwork(selected)
    const image = await createColoredIconDataUri(
      layer,
      color,
      ICON_CROP_OUTPUT_SIZE,
      corners.get(selected)
    )
    if (!image) throw new Error('Empty image')
    const usesText = choice === 'text' || (choice === 'current' && initial.text !== undefined)
    return {
      image,
      ...(image === layer ? {} : { artwork: layer, color }),
      ...(usesText ? { text: text.iconText, textColor: text.iconTextColor } : {}),
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || crop || !selected) return
    setSaving(true)
    setError('')
    try {
      const next = await appearance()
      const displayName = name.trim() || defaultName
      if (displayName === defaultName) delete next.name
      else next.name = displayName
      await setSetting('hiddenIconsEntryAppearance', next)
      onClose()
      toast.success(translate('“{name}”已更新。', { name: displayName }))
    } catch {
      setSaving(false)
      setError(translate('设置保存失败，请稍后重试。'))
    }
  }

  return (
    <dialog
      ref={setDialog}
      aria-labelledby={titleId}
      className="window-portal-overlay overflow-hidden bg-black/25 text-foreground before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:backdrop-blur-[2px] open:flex"
      onCancel={event => {
        event.preventDefault()
        if (crop) setCrop(null)
        else if (!busy) onClose()
      }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          event.currentTarget.querySelector('form')?.requestSubmit()
        }
      }}
    >
      <form
        inert={!!crop}
        className="m-auto flex max-h-[93vh] w-[min(44rem,94vw)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        onSubmit={event => void save(event)}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border/80 px-5 py-3.5">
          <div className="space-y-1">
            <h2 id={titleId} className="text-base font-semibold">
              {translate('编辑图标信息')}
            </h2>
            <p className="text-xs leading-5 text-muted-foreground">
              {translate('仅修改启动台入口的名称和图标。')}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={translate('关闭')}
            onClick={onClose}
            disabled={busy}
          >
            <X />
          </Button>
        </div>
        <NativeScrollArea className="min-h-0 overflow-y-auto px-5 py-4">
          <div className="grid gap-y-3 sm:grid-cols-[max-content_minmax(0,1fr)] sm:gap-x-3">
            <AddIconAppearanceFields
              entryKind="app"
              iconTextInputId={textId}
              selectedIconSource={choice}
              currentIconPreview={current}
              resolveArtworkSource={source => (source === current ? artwork : source)}
              automaticPreview={target}
              automaticPreviewLoading={false}
              automaticPreviewLabel={translate('默认图标')}
              websitePreview=""
              websitePreviews={[]}
              customPreview={custom}
              customPreviewLoading={false}
              iconColor={color}
              iconText={text.iconText}
              iconTextColor={text.iconTextColor}
              textIconPreview={text.textIconPreview}
              onIconSourceChange={select}
              onColorChange={setColor}
              onTextChange={value => {
                select('text')
                text.changeText(value)
              }}
              onTextColorChange={value => {
                select('text')
                text.changeTextColor(value)
              }}
              onOpenCropEditor={setCrop}
              onPickCustomIcon={() => void pick()}
              disabled={busy}
            />
            <AddIconFormRow label={translate('显示名称')} labelFor={nameId}>
              <div className="flex gap-2">
                <Input
                  id={nameId}
                  ref={nameInput}
                  maxLength={64}
                  value={name}
                  placeholder={defaultName}
                  onChange={event => setName(event.target.value)}
                  disabled={busy}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setName(defaultName)
                    setTarget(HIDDEN_ENTRY_LOCK)
                    setChoice('target')
                    setColor('none')
                  }}
                >
                  {translate('恢复默认')}
                </Button>
              </div>
            </AddIconFormRow>
          </div>
          {error && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </NativeScrollArea>
        <AddIconFormActions
          editing
          submitting={saving}
          submitDisabled={busy || !selected}
          onCancel={onClose}
        />
      </form>
      {crop && dialog && (
        <IconCropDialog
          open
          source={crop.source}
          portalContainer={dialog}
          initialColor={color}
          onCancel={() => setCrop(null)}
          onApply={applyCrop}
        />
      )}
    </dialog>
  )
}
