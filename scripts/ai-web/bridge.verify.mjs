import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

function launch(t) {
  const cwd = mkdtempSync(resolve('ai-web/session-'))
  const root = process.env.WEB_TEST_ROOT ?? '.'
  const file = resolve(root, 'ai-web/bridge.mjs')
  const child = spawn(
    resolve(root, 'ai-web/node.exe'),
    [
      '--permission',
      `--allow-fs-read=${file}`,
      `--allow-fs-read=${cwd}`,
      `--allow-fs-write=${cwd}`,
      file,
    ],
    { cwd, env: { HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd }, timeout: 8000 }
  )
  t.after(() => {
    child.kill()
    rmSync(cwd, { recursive: true, force: true })
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  child.stderr.on('data', d => console.error(String(d)))
  return {
    child,
    lines,
    exit: once(child, 'exit'),
    write: data => child.stdin.write(JSON.stringify(data) + '\n'),
  }
}
for (const [query, cancel] of [
  ['DBeaver 软件用途', false],
  ['DbGate DbGate Team 软件用途', false],
  ['DbGate DbGate Team 软件用途', true],
])
  test(cancel ? 'stop blocked transport' : `one isolated Exa request: ${query}`, async t => {
    const { child, lines, write, exit } = launch(t)
    const params = { query, numResults: 3 }
    write(params)
    assert.deepEqual(JSON.parse((await lines.next()).value), {
      ...params,
      type: 'auto',
      contents: { highlights: true },
    })
    if (cancel) child.kill()
    else {
      write({
        results: [
          { title: 'DBeaver', url: 'https://dbeaver.io/', highlights: ['Database manager'] },
        ],
      })
      assert.equal((await lines.next()).value, 'done')
    }
    assert.equal((await exit)[0] === 0, !cancel)
    assert.equal((await lines.next()).done, true)
  })
