const previewPath = /^http:\/\/dgoicon\.localhost\/(64|128|192|256)\/([a-f0-9]{64})$/

export function iconPreviewSize(source: string, size: 64 | 128 | 192 | 256) {
  return source.replace(previewPath, `http://dgoicon.localhost/${size}/$2`)
}

export function isLocalArtwork(source: string) {
  return source.startsWith('data:image/') || previewPath.test(source)
}

/** Canvas can read the custom protocol only when the image opts into CORS. */
export function createArtworkImage(source: string) {
  const image = new Image()
  if (previewPath.test(source)) image.crossOrigin = 'anonymous'
  return image
}

type Entry = { result: string | null; pending: Promise<string | null>; bytes: number }

/** Coalesce decodes, and bound retained strings even for large custom data URLs. */
export function createArtworkCache(
  decode: (source: string) => Promise<string | null>,
  budget: number
) {
  const entries = new Map<string, Entry>()
  let bytes = 0
  function drop(key: string) {
    const entry = entries.get(key)
    if (entry) bytes -= entry.bytes
    entries.delete(key)
  }
  function trim() {
    while (entries.size && (entries.size > 128 || bytes > budget))
      drop(entries.keys().next().value!)
  }
  function load(source: string) {
    if (!isLocalArtwork(source)) return Promise.resolve(null)
    const existing = entries.get(source)
    if (existing) {
      entries.delete(source)
      entries.set(source, existing)
      return existing.pending
    }
    const pending = decode(source).catch(() => null)
    const entry: Entry = { result: null, pending, bytes: source.length * 2 }
    entries.set(source, entry)
    bytes += entry.bytes
    trim()
    void pending.then(result => {
      if (entries.get(source) !== entry) return
      if (!result) return drop(source)
      entry.result = result
      entry.bytes += result.length * 2
      bytes += result.length * 2
      trim()
    })
    return pending
  }
  const read = (source: string | undefined) =>
    source ? (entries.get(source)?.result ?? null) : null
  return {
    load,
    read,
    clear: () => {
      entries.clear()
      bytes = 0
    },
  }
}
