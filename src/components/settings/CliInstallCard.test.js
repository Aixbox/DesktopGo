import assert from 'node:assert/strict'
import test from 'node:test'
import { renderModule } from '../ai/renderAiTestModule.js'

for (const [product, cli] of [
  ['DesktopGo', 'desktopgo-cli'],
  ['DesktopGo Test', 'desktopgo-test-cli'],
  ['DesktopGo Dev', 'desktopgo-dev-cli'],
]) {
  test(`${product} uses the matching command in onboarding, settings and the copied prompt`, async () => {
    const calls = []
    let copied
    const state = []
    let cursor = 0
    let mounted = false
    const { CliInstallCard } = renderModule(
      '../settings/CliInstallCard.tsx',
      {
        react: {
          useState: initial => {
            const index = cursor++
            if (state.length <= index) state.push(initial)
            return [state[index], value => (state[index] = value)]
          },
          useEffect: effect => {
            if (!mounted) effect()
            mounted = true
          },
        },
        '@/lib/i18n': {
          translate: (text, params) => text.replace(/[{](\w+)[}]/g, (_, key) => params[key]),
        },
        '@tauri-apps/api/core': {
          invoke: async (command, { install }) => {
            calls.push([command, install])
            return { installed: install, current: install, path: `bin/${cli}.exe` }
          },
        },
        'lucide-react': { Terminal: 'terminal', Copy: 'copy' },
        '../ui/useCopyText': { useCopyText: text => ({ copy: () => (copied = text) }) },
        '../ui/button': { Button: 'button' },
        '../ui/setting-components': { SettingCard: 'card' },
      },
      { window: { __DESKTOPGO_DEFAULTS__: { cli, product } } }
    )
    const card = (compact = false) => {
      cursor = 0
      return CliInstallCard({ compact }).props.children
    }
    const button = () => card()[0].props.children[1].props
    assert.ok(button().disabled)
    await new Promise(resolve => setImmediate(resolve))
    const [header, prompt] = card()[1].props.children
    header.props.children[1].props.onClick()
    assert.equal(copied, prompt.props.children)
    const label = cli === 'desktopgo-cli' ? 'DesktopGo CLI' : `${product} CLI (${cli})`
    assert.equal(
      copied,
      `使用 ${label} 整理启动台的图标，把启动台的图标按照分类整理成文件夹，把图标排版整理美化，不要移动dock栏的图标。`
    )
    assert.deepEqual(calls, [['cli_status', false]])
    assert.equal(button().children[1], '安装 CLI')
    await button().onClick()
    assert.deepEqual(calls[1], ['cli_status', true])
    assert.ok(button().disabled)
    assert.equal(button().children[1], 'CLI 已安装')
    const instructions = card()[0].props.children[0].props.children[1].props.children
    const compact = card(true)[1].props.children
    assert.equal(instructions[0].props.children, `保持 ${product} 运行，在新终端中执行`)
    assert.equal(compact[0], instructions[0].props.children)
    for (const [, code] of [instructions, compact]) {
      assert.equal(code.props.children.join(''), `${cli} --help`)
    }
  })
}
