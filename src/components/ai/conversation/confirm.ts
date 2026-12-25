// Tauri injects an asynchronous implementation of the otherwise synchronous DOM API.
// Bind the gesture to both the mounted view and a fresh read of the reviewed data.
export async function confirmUnchanged<T>(
  message: string,
  expected: T,
  read: () => Promise<T>,
  current: () => boolean,
  confirm: (message: string) => unknown = message => window.confirm(message)
) {
  try {
    const reviewed = JSON.stringify(expected)
    if (!current() || (await confirm(message)) !== true || !current()) return false
    const actual = await read()
    return current() && JSON.stringify(actual) === reviewed
  } catch {
    return false
  }
}
