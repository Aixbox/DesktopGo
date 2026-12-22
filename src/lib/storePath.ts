// The dev instance has its own Tauri ID but keeps the existing dev/ stores.
export function storePath(file: string): string {
  const directory = globalThis.window?.__DESKTOPGO_DEFAULTS__?.storeDir
  return directory ? `${directory}/${file}` : file
}
