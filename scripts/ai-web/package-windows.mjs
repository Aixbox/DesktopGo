import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

assert.equal(process.platform, 'win32')
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
const archive = `desktopgo-ai-web-win32-${process.arch}.zip`
const files = [
  'node.exe',
  'bridge.mjs',
  'LICENSE-node',
  'LICENSE-pi',
  'LICENSE-typebox',
  'LICENSE-limit',
  'LICENSE-queue',
].map(name => `ai-web/${name}`)
execFileSync(tar, ['-acf', archive, ...files])
const dir = 'ai-web/unpacked'
mkdirSync(dir, { recursive: true })
execFileSync(tar, ['-xf', archive, '-C', dir])
for (const file of files) assert.ok(readFileSync(file).equals(readFileSync(join(dir, file))))
execFileSync(process.execPath, ['--test', 'bridge.verify.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, WEB_TEST_ROOT: dir },
})
console.log(archive, createHash('sha256').update(readFileSync(archive)).digest('hex'))
