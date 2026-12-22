export function isReadableDialogDirectory(value: string | null): boolean {
  const path = value?.trim() ?? ''
  return path.startsWith('\\\\') || /^[a-z]:\\/i.test(path)
}

export function resolveCompanionBounds(input: {
  dialog: { x: number; y: number; width: number; height: number }
  workArea: { x: number; y: number; width: number; height: number }
  companionWidth: number
  companionHeight: number
  margin: number
}) {
  const width = Math.min(input.companionWidth, input.workArea.width)
  const height = Math.min(input.companionHeight, input.workArea.height)
  const maxX = input.workArea.x + input.workArea.width - width
  const maxY = input.workArea.y + input.workArea.height - height
  const centeredX = input.dialog.x + Math.floor((input.dialog.width - width) / 2)
  const belowY = input.dialog.y + input.dialog.height + input.margin
  const aboveY = input.dialog.y - height - input.margin
  const preferredY = belowY + height <= input.workArea.y + input.workArea.height ? belowY : aboveY

  return {
    x: Math.max(input.workArea.x, Math.min(centeredX, maxX)),
    y: Math.max(input.workArea.y, Math.min(preferredY, maxY)),
    width,
    height,
  }
}

export function mapSearchResultToDialogDirectory(
  path: string,
  isFolder: boolean,
  parent: string
): string | null {
  const normalizedPath = normalizeWindowsPath(path)
  const normalizedParent = normalizeWindowsPath(parent)
  if (!normalizedPath) return null
  if (isFolder) return isReadableDialogDirectory(normalizedPath) ? normalizedPath : null
  if (!normalizedParent) return null
  if (/^[a-z]:\\$/i.test(normalizedPath) || normalizedPath === '\\') return normalizedPath
  return isReadableDialogDirectory(normalizedParent) ? normalizedParent : null
}

function normalizeWindowsPath(value: string): string {
  const path = value.trim().replace(/\//g, '\\').replace(/\\+$/, '')
  if (/^[a-z]:$/i.test(path)) return `${path}\\`
  if (/^\\{2}[^\\]+\\[^\\]+\\?$/.test(path)) return path.replace(/\\+$/, '') + '\\'
  return path
}
