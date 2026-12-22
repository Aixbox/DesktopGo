export function isReadableDialogDirectory(value: string | null): boolean {
  const path = value?.trim() ?? ''
  return /^[a-z]:\\/i.test(path) || /^\\\\(?![?.]\\)[^\\]+\\[^\\]+/.test(path)
}

export function mapSearchResultToDialogDirectory(
  path: string,
  isFolder: boolean,
  parent: string
): string | null {
  const normalizedPath = normalizeWindowsPath(path)
  if (!normalizedPath || isFolder) return normalizedPath
  return normalizeWindowsPath(parent)
}

function normalizeWindowsPath(value: string): string | null {
  const absolute = value.trim().replace(/\//g, '\\')
  if (!isReadableDialogDirectory(absolute)) return null
  const path = absolute.replace(/\\+$/, '')
  if (/^[a-z]:$/i.test(path)) return `${path}\\`
  if (/^\\{2}[^\\]+\\[^\\]+\\?$/.test(path)) return path.replace(/\\+$/, '') + '\\'
  return path
}
