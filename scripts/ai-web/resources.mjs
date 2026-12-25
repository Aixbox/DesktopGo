import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const files = [
  'node.exe',
  'bridge.mjs',
  'LICENSE-node',
  'LICENSE-pi',
  'LICENSE-typebox',
  'LICENSE-limit',
  'LICENSE-queue',
]

// Tauri replaces resource arrays on merge. Preserve the existing globs and use
// exact paths relative to src-tauri: ../ sources would install under _up_.
export function withResources(native, source, env, build) {
  const { bundle } = JSON.parse(readFileSync(join(native, 'tauri.conf.json'), 'utf8'))
  if (!Array.isArray(bundle.resources)) throw Error('Expected a Tauri resource list')
  const pins = new Map([
    ['node.exe', env.DESKTOPGO_WEB_NODE_SHA256],
    ['bridge.mjs', env.DESKTOPGO_WEB_BRIDGE_SHA256],
  ])
  for (const pin of pins.values()) {
    if (typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin))
      throw Error('Missing approved SHA-256')
  }
  const stage = join(native, 'ai-web')
  mkdirSync(stage) // Never overwrite or clean a pre-existing directory.
  try {
    for (const name of files) {
      const path = join(source, name)
      if (!lstatSync(path).isFile()) throw Error(`Not a regular file: ${name}`)
      const bytes = readFileSync(path)
      if (!bytes.length) throw Error(`Empty resource: ${name}`)
      if (pins.has(name) && createHash('sha256').update(bytes).digest('hex') !== pins.get(name)) {
        throw Error(`Unapproved resource: ${name}`)
      }
      writeFileSync(join(stage, name), bytes, { flag: 'wx' })
    }
    const resources = [...bundle.resources, ...files.map(name => `ai-web/${name}`)]
    build({ bundle: { resources } })
  } finally {
    rmSync(stage, { recursive: true })
  }
}
