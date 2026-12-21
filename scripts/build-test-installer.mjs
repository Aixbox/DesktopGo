import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '@tauri-apps/cli'

const [sequence = '1', ...extra] = process.argv.slice(2)
if (!/^[1-9]\d*$/.test(sequence) || extra.length) {
  throw new Error('用法：pnpm build:installer:test [正整数序号]')
}

const tauri = fileURLToPath(new URL('../src-tauri/', import.meta.url))
const release = JSON.parse(await readFile(path.join(tauri, 'tauri.conf.json'), 'utf8'))
const config = JSON.parse(await readFile(path.join(tauri, 'tauri.nsis.test.conf.json'), 'utf8'))
config.version = `${release.version.split(/[+-]/)[0]}-test.${sequence}`

// Keep Tauri's renamed executable and NSIS output outside the release tree.
process.env.CARGO_TARGET_DIR = path.join(tauri, 'target', 'installer-test')
await run(['build', '--bundles', 'nsis', '--ci', '--config', JSON.stringify(config)])
