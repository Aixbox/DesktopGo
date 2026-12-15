import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createAiReplyStream } from './aiReplyStream.ts'
import * as agentContext from './agentContext.ts'
import * as interaction from './aiOrganizePanelInteraction.ts'
import * as toolLabels from '../chat/toolLabels.ts'
import { renderModule } from './renderAiTestModule.js'

const require = createRequire(import.meta.url)

test('turn rail jumps to archived and recent user messages in the transcript, not the window', () => {
  const view = {
    scrollTo({ top }) {
      this.scrollTop = top
    },
    scrollTop: 650,
    scrollHeight: 950,
    clientHeight: 300,
    getBoundingClientRect: () => ({ top: 52 }),
    querySelectorAll: () =>
      [16, 352, 811].map(top => ({
        getBoundingClientRect: () => ({ top: 52 + top - view.scrollTop }),
      })),
    addEventListener() {},
  }
  const { AiTurnRail } = renderModule(
    './AiTurnRail.tsx',
    {
      react: {
        memo: component => component,
        useMemo: read => read(),
        useRef: current => ({ current }),
        useState: initial => [initial, () => {}],
        useLayoutEffect: effect => effect(),
      },
      './agentContext': agentContext,
      './aiOrganizePanelInteraction': interaction,
    },
    {
      ResizeObserver: class {
        observe() {}
      },
    }
  )
  const pair = id => [
    { id, role: 'user', content: `prompt ${id}` },
    { id: `answer-${id}`, role: 'assistant', content: 'done' },
  ]
  const session = { archivedMessages: pair('a'), messages: [...pair('b'), ...pair('c')] }
  const followRef = { current: true }
  const tree = AiTurnRail({ session, transcript: { current: view }, followRef })
  const buttons = tree.props.children[0].props.children
  assert.equal(buttons.length, 3)
  assert.equal(buttons[2].props['aria-current'], 'location')
  buttons[0].props.onClick()
  assert.equal(view.scrollTop, 0)
  assert.equal(followRef.current, false)
  buttons[1].props.onClick()
  assert.equal(view.scrollTop, 336)
  assert.equal(interaction.activeTurnIndex(view, view.querySelectorAll()), 1)
  buttons[2].props.onClick()
  assert.equal(view.scrollTop, 650)
  assert.equal(followRef.current, true)
})

test('live status reflects model and tool events without adding status messages to the transcript', () => {
  const { AiTaskStatus } = renderModule('./AiTaskStatus.tsx', {
    'lucide-react': require('lucide-react'),
    '../chat/TextShimmer': { TextShimmer: 'span' },
    '../chat/toolLabels': toolLabels,
    './aiOrganizePanelModel': { formatAiDuration: () => '4s' },
    '@/lib/i18n': { translate: (text, params) => text.replace('{action}', params?.action ?? '') },
  })
  let frame
  const stream = createAiReplyStream(next => {
    frame = next
  })
  const status = () =>
    renderToStaticMarkup(createElement(AiTaskStatus, { reply: frame, elapsedMs: 4000 }))
  stream.reset()
  assert.match(status(), /正在等待模型响应.*4s/)
  stream.push({ phase: 'reasoningToken', token: 'A' })
  assert.match(status(), /正在思考/)
  const tool = { toolCallId: '1', toolName: 'get_layout' }
  stream.push({ ...tool, phase: 'toolPending' })
  assert.match(status(), /正在准备工具调用/)
  stream.push({ ...tool, phase: 'toolCall', detail: '{}' })
  assert.match(status(), /正在执行：读取布局/)
  stream.push({ ...tool, phase: 'toolResult', detail: '{"ok":true}' })
  assert.match(status(), /正在分析结果：读取布局/)
  stream.push({ phase: 'compacting' })
  assert.match(status(), /正在压缩上下文/)
  stream.push({ phase: 'token', token: 'done' })
  assert.match(status(), /正在生成回复/)
  assert.equal(stream.answer(), 'done')
  assert.deepEqual(
    stream.finish().parts.map(p => p.type),
    ['reasoning', 'tool', 'text']
  )
})
