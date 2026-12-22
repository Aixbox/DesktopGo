import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
let aiOpen = false
const modules = {
  'react/jsx-runtime': require('react/jsx-runtime'),
  'lucide-react': Object.fromEntries(
    ['AlignCenter', 'Archive', 'Bot', 'Minus', 'Pin', 'Wallpaper', 'X'].map(name => [name, name])
  ),
  '@/lib/i18n': { translate: text => text },
  './LaunchpadUpdateButton': { LaunchpadUpdateButton: () => null },
  './useAiWindowOpen': { useAiWindowOpen: () => aiOpen },
}
const exports = {}
runInNewContext(
  ts.transpileModule(
    readFileSync(new URL('./LaunchpadWindowControls.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }
  ).outputText,
  {
    exports,
    require(name) {
      assert.ok(name in modules, `Unexpected module: ${name}`)
      return modules[name]
    },
  }
)

function buttons(tile, busy = false, onOpenDrawer) {
  const noop = () => {}
  const tree = exports.LaunchpadWindowControls({
    windowPersistentEnabled: true,
    alwaysOnTopEnabled: false,
    desktopTileEnabled: tile,
    desktopTileBusy: busy,
    onOpenDrawer,
    onToggleAi: noop,
    onToggleAlwaysOnTop: noop,
    onToggleDesktopTile: noop,
    onCenterDesktopTile: noop,
    onMinimize: noop,
    onClose: noop,
  })
  const result = []
  function visit(element) {
    if (Array.isArray(element)) return element.forEach(visit)
    if (!element?.props) return
    if (typeof element.type === 'function') return visit(element.type(element.props))
    if (element.type === 'button') result.push(element)
    visit(element.props.children)
  }
  visit(tree)
  return result
}

test('the optional drawer control opens once and suppresses background clicks', () => {
  let opens = 0
  let stopped = false
  const isDrawer = button => button.props['aria-label'] === '打开抽屉'
  assert.equal(buttons(false).find(isDrawer), undefined)
  const control = buttons(false, false, () => opens++).find(isDrawer)
  assert.equal(control.props.title, '打开抽屉')
  assert.equal(control.props.type, 'button')
  assert.equal(control.props.disabled, false)
  control.props.onClick({ stopPropagation: () => (stopped = true) })
  assert.equal(opens, 1)
  assert.equal(stopped, true)
})

test('tile mode exposes exit and center controls and removes ordinary window actions', () => {
  const controls = buttons(true)
  assert.deepEqual(
    controls.map(button => button.props['aria-label']),
    ['退出桌面磁贴模式', '定位到桌面中心', '打开 AI 整理']
  )
  assert.equal(controls[0].props['aria-pressed'], true)
  assert.equal(controls[0].props.children.props.children.type, 'Wallpaper')
  assert.equal(controls[0].props.title, '退出桌面磁贴模式')
})

test('normal mode keeps the tile entry separate from pinning and disables pending changes', () => {
  const controls = buttons(false, true)
  assert.deepEqual(
    controls.map(button => button.props['aria-label']),
    ['开启桌面磁贴模式', '打开 AI 整理', '置顶窗口', '最小化', '关闭窗口']
  )
  assert.equal(controls[0].props.disabled, true)
  assert.equal(controls[0].props['aria-pressed'], false)
  assert.equal(controls[0].props.children.props.children.type, 'Wallpaper')
  assert.equal(controls[2].props.children.props.children.type, 'Pin')
})

test('an open AI window has an accented control in regular and desktop tile modes', () => {
  assert.equal(buttons(false)[1].props['aria-pressed'], false)
  aiOpen = true
  for (const tile of [false, true]) {
    const control = buttons(tile).find(button => button.props.title.includes('AI 整理已打开'))
    assert.equal(control.props['aria-pressed'], true)
    assert.match(control.props.className, /accent-tonal/)
    assert.equal(control.props.disabled, false)
  }
  aiOpen = false
})
