import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'

const source = readFileSync(new URL('./AppLaunchStatus.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function mountStatus(context) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const exports = {}
  const updates = []
  let listener
  let cleanup
  const modules = {
    react: {
      useState: initial => [updates.at(-1) ?? initial, value => updates.push(value)],
      useEffect: effect => {
        cleanup ??= effect()
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'lucide-react': { LoaderCircle: 'LoaderCircle' },
    '@/lib/i18n': { translate: (message, { name }) => message.replace('{name}', name) },
    '@/stores/iconStore': {
      subscribeToAppLaunch: callback => {
        listener = callback
        return () => {
          listener = undefined
        }
      },
    },
  }
  runInNewContext(compiled, {
    exports,
    require: name => modules[name],
    window: { setTimeout, clearTimeout },
    performance: { now: Date.now.bind(Date) },
  })
  const render = exports.AppLaunchStatus
  assert.equal(render().props.children, null)
  return {
    render,
    launch: (name, request) => listener?.(name, request),
    tick: duration => context.mock.timers.tick(duration),
    unmount: cleanup,
    updates,
  }
}

test('fast launches show an immediate non-interactive status for a readable interval', async context => {
  const status = mountStatus(context)
  const request = Promise.resolve()
  status.launch('编辑器', request)
  const region = status.render().props
  assert.equal(region.role, 'status')
  assert.match(region.className, /pointer-events-none/)
  const [spinner, message] = region.children.props.children
  assert.match(spinner.props.className, /motion-safe:animate-spin/)
  assert.equal(message.props.children, '正在打开 编辑器…')
  status.tick(200)
  await request
  status.tick(999)
  assert.ok(status.render().props.children)
  status.tick(1)
  assert.equal(status.render().props.children, null)
})

test('only the latest launch can dismiss the status, even for repeated clicks', async context => {
  const status = mountStatus(context)
  const first = Promise.withResolvers()
  const latest = Promise.withResolvers()
  status.launch('浏览器', Promise.resolve())
  await Promise.resolve()
  status.launch('编辑器', first.promise)
  status.launch('编辑器', latest.promise)
  status.tick(1500)
  first.resolve()
  await first.promise
  assert.equal(status.updates.at(-1), '编辑器')
  latest.resolve()
  await latest.promise
  assert.equal(status.updates.at(-1), null)
})

test('failed launches dismiss immediately and stalled launches time out', async context => {
  const status = mountStatus(context)
  status.launch('编辑器', Promise.reject(new Error('failed')))
  await Promise.resolve()
  assert.equal(status.updates.at(-1), null)
  status.launch('浏览器', Promise.withResolvers().promise)
  status.tick(10_000)
  assert.equal(status.updates.at(-1), null)
})

test('leaving tile mode stops pending timers and ignores later launch events', async context => {
  const status = mountStatus(context)
  const pending = Promise.withResolvers()
  status.launch('编辑器', pending.promise)
  status.unmount()
  pending.resolve()
  await pending.promise
  status.launch('浏览器', Promise.resolve())
  status.tick(10_000)
  assert.deepEqual(status.updates, ['编辑器'])
})
