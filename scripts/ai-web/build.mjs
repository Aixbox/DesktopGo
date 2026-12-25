import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'

const archive = 'pi-web-access-0.49.0.tgz'
assert.equal(
  createHash('sha512').update(readFileSync(archive)).digest('base64'),
  'MiE3NO5Rx/b9waOtHjKyutQH39aPVHnS6i5aR1qx38mKu4XiTGrGO3Ohq24eGMntwFCY2/qNsgsJtc5wNG/5Gw=='
)
execFileSync('tar', ['-xf', archive, 'package/dist/index.js', 'package/LICENSE'])
mkdirSync('ai-web', { recursive: true })
// Only static imports needed by web_search. No Pi application, MCP, browser or model libraries.
await build({
  entryPoints: ['bridge.mjs'],
  outfile: 'ai-web/bridge.mjs',
  platform: 'node',
  format: 'esm',
  bundle: true,
  target: 'node22.19',
  plugins: [
    {
      name: 'isolated-host',
      setup(b) {
        b.onResolve({ filter: /.*/ }, ({ kind, path }) => {
          if (kind === 'dynamic-import' && !path.startsWith('node:') && !path.startsWith('./'))
            return { path, namespace: 'disabled' }
          if (path.startsWith('@earendil-works/')) return { path, namespace: 'host' }
        })
        b.onLoad({ filter: /.*/, namespace: 'disabled' }, () => ({
          contents: `throw Error('disabled')`,
          loader: 'js',
        }))
        b.onLoad({ filter: /.*/, namespace: 'host' }, () => ({
          contents: `export const getAgentDir=()=>process.cwd(),buildSessionContext=()=>({messages:[]}),Box=class{},Text=class{},truncateToWidth=x=>x`,
          loader: 'js',
        }))
      },
    },
  ],
})
copyFileSync(process.execPath, 'ai-web/node.exe')
for (const [name, path] of Object.entries({
  node: join(dirname(process.execPath), 'LICENSE'),
  pi: 'package/LICENSE',
  typebox: 'node_modules/typebox/license',
  limit: 'node_modules/p-limit/license',
  queue: 'node_modules/yocto-queue/license',
}))
  copyFileSync(path, `ai-web/LICENSE-${name}`)
for (const name of ['node.exe', 'bridge.mjs'])
  console.log(
    name,
    createHash('sha256')
      .update(readFileSync(`ai-web/${name}`))
      .digest('hex')
  )
