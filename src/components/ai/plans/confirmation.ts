// Tauri overrides the synchronous DOM method with an asynchronous command.
// Leave headroom for revalidation before layout_bridge's 90 second timeout.
export const confirmationLifetime = 60_000

export async function confirmed(message: string, deadline: number): Promise<boolean> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const expired = new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), remaining)
    })
    const answer = await Promise.race([window.confirm(message), expired])
    return answer === true && Date.now() < deadline
  } catch {
    // Missing command permission, a closed WebView, or a rejected native prompt.
    return false
  } finally {
    clearTimeout(timer)
  }
}
