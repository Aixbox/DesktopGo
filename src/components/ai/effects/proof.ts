// Same-origin consumer channel only. The controller compares this locally and
// replaces it with W04's per-scope opaque reference before any model/tool call.
export async function imageProof(image: string, source: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([source, image]))
  )
  return {
    resourceId:
      'render:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''),
  }
}
