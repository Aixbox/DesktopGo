import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { withResources } from './resources.mjs'

const native = resolve(import.meta.dirname, '../../src-tauri')
const names = [
  'node.exe',
  'bridge.mjs',
  'LICENSE-node',
  'LICENSE-pi',
  'LICENSE-typebox',
  'LICENSE-limit',
  'LICENSE-queue',
]
const hash = name => createHash('sha256').update(name).digest('hex')
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'desktopgo web '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'input')
  mkdirSync(source)
  for (const name of [...names, 'unexpected']) writeFileSync(join(source, name), name)
  copyFileSync(join(native, 'tauri.conf.json'), join(root, 'tauri.conf.json'))
  const pins = {
    DESKTOPGO_WEB_NODE_SHA256: hash('node.exe'),
    DESKTOPGO_WEB_BRIDGE_SHA256: hash('bridge.mjs'),
  }
  return { root, source, pins, stage: join(root, 'ai-web') }
}

test('optional NSIS overlay preserves default resources and stages only seven exact paths', t => {
  const { root, source, pins, stage } = fixture(t)
  const base = JSON.parse(readFileSync(join(root, 'tauri.conf.json'), 'utf8')).bundle
  assert.ok(base.resources.every(path => !path.includes('ai-web')))
  const template = readFileSync(join(native, base.windows.nsis.template), 'utf8')
  assert.match(template, /\{\{#each resources\}\}\s+File .*\/oname=\{\{this\.\[1\]\}\}/)
  let built = false
  withResources(root, source, pins, config => {
    built = true
    const paths = names.map(name => `ai-web/${name}`)
    assert.deepEqual(config, { bundle: { resources: [...base.resources, ...paths] } })
    assert.deepEqual(readdirSync(stage).sort(), [...names].sort())
    for (const path of paths) assert.equal(readFileSync(join(root, path), 'utf8'), path.slice(7))
  })
  assert.ok(built && !existsSync(stage))
  assert.throws(
    () =>
      withResources(root, source, pins, () => {
        throw Error('build failed')
      }),
    /build failed/
  )
  assert.ok(!existsSync(stage))
  mkdirSync(stage)
  assert.throws(() => withResources(root, source, pins, assert.fail), /EEXIST/)
  assert.ok(existsSync(stage))
})

test('missing files, empty licenses and missing or mismatched approvals stop before building', t => {
  const { root, source, pins, stage } = fixture(t)
  for (const key of Object.keys(pins)) {
    for (const value of [undefined, '', 'invalid', hash('wrong')]) {
      assert.throws(
        () => withResources(root, source, { ...pins, [key]: value }, assert.fail),
        /approved/
      )
    }
  }
  for (const name of names) {
    const file = join(source, name)
    rmSync(file)
    assert.throws(() => withResources(root, source, pins, assert.fail), /ENOENT/)
    writeFileSync(file, '')
    assert.throws(() => withResources(root, source, pins, assert.fail), /Empty resource/)
    writeFileSync(file, name)
    assert.ok(!existsSync(stage))
  }
})
