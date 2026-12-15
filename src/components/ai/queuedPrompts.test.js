import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function queueFixture(dispatch) {
  const exports = {}
  const source = readFileSync(new URL('./useQueuedPrompts.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  let waiting = []
  const react = {
    useRef: current => ({ current }),
    useState: () => [
      waiting,
      items => {
        waiting = items
      },
    ],
    useCallback: fn => fn,
  }
  runInNewContext(outputText, {
    exports,
    require: name => (name === 'react' ? react : require(name)),
  })
  return { ...exports.useQueuedPrompts(dispatch), waiting: () => [...waiting] }
}

test('the queue has one consumer, pauses on failure, and clears pending tasks without running them', async () => {
  const calls = []
  const first = Promise.withResolvers()
  const queue = queueFixture(async item => {
    calls.push(item)
    return item === 1 ? first.promise : item !== 2
  })
  for (const n of [1, 2, 3]) queue.enqueue(n)
  assert.deepEqual(calls, [1])
  first.resolve(true)
  await new Promise(setImmediate)
  assert.deepEqual(calls, [1, 2])
  assert.deepEqual(queue.waiting(), [3])
  await queue.drain()
  assert.deepEqual(calls, [1, 2, 3])
  const paused = Promise.withResolvers()
  const running = queue.drain(() => paused.promise)
  for (let i = 0; i < 10; i++) assert.ok(queue.enqueue(i))
  assert.equal(queue.enqueue(11), false)
  queue.clear()
  paused.resolve(true)
  await running
  assert.deepEqual(calls, [1, 2, 3])
})
