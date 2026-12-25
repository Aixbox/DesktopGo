export type Confirm = (details: string) => boolean | Promise<boolean>

/** Desktop Tauri overrides confirm with a Promise despite the DOM declaration. Neither
 * a pending dialog nor a rejected IPC is evidence of local owner approval. */
export async function approved(
  signal: AbortSignal,
  live: () => boolean,
  ask: () => boolean | Promise<boolean>
) {
  if (signal.aborted || !live()) return false
  let cancel!: () => void
  const aborted = new Promise<false>(resolve => {
    cancel = () => resolve(false)
  })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const answer = await Promise.race([ask(), aborted])
    return answer === true && !signal.aborted && live()
  } catch {
    return false
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
