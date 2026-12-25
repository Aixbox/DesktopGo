import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { withResources } from './resources.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 only')
const mode = process.argv[2]
if (process.argv.length !== 3 || !['--check', '--build'].includes(mode)) {
  throw Error('Expected --check or --build')
}
const root = resolve(import.meta.dirname, '../..')
const source = resolve(import.meta.dirname, 'ai-web')
withResources(resolve(root, 'src-tauri'), source, process.env, config => {
  if (mode === '--check') {
    console.log(JSON.stringify(config))
    return
  }
  const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js')
  execFileSync(
    process.execPath,
    [
      cli,
      'build',
      '--ci',
      '--bundles',
      'nsis',
      '--target',
      'x86_64-pc-windows-msvc',
      '--config',
      JSON.stringify(config),
    ],
    { cwd: root, stdio: 'inherit' }
  )
})
