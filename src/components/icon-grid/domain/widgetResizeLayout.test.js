import { deepStrictEqual } from 'node:assert/strict'
import { applyWidgetResizeLayout } from './widgetResizeLayout.ts'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const widget = {
  kind: 'widget',
  id: 'clock',
  provider: 'clock.provider',
  label: 'Clock',
  spanX: 1,
  spanY: 1,
  minSpanX: 1,
  minSpanY: 1,
  maxSpanX: 2,
  maxSpanY: 2,
}
const result = applyWidgetResizeLayout({
  items: [widget],
  slots: ['widget:clock', null, null, null],
  dockKeys: [],
  pageSize: 4,
  columns: 2,
  widgetId: 'clock',
  nextSpanX: 2,
  nextSpanY: 1,
  revision: 0,
})
assert(
  result?.items[0].spanX === 2 && result.revision === 1,
  'Widget layout resize 应提交新的 span/revision'
)
assert(result?.slots[0] === 'widget:clock', 'Widget resize 应保留原 anchor')

const rejected = applyWidgetResizeLayout({
  items: [widget, { kind: 'icon', key: 'other', icon: {} }],
  slots: ['widget:clock', 'other', null, null],
  dockKeys: [],
  pageSize: 4,
  columns: 2,
  widgetId: 'clock',
  nextSpanX: 2,
  nextSpanY: 1,
  revision: 0,
})
assert(rejected === null, '占用单元应拒绝 Widget layout resize')

const pin = { kind: 'icon', key: 'pin', icon: {} }
const folder = {
  kind: 'folder',
  id: 'tools',
  name: 'Tools',
  size: '1x1',
  children: [{ ...pin, key: 'child' }],
}
const request = {
  items: [pin, widget, folder],
  slots: ['widget:clock', null, null, null],
  dockKeys: ['pin', 'folder:tools'],
  pageSize: 4,
  columns: 2,
  widgetId: 'clock',
  nextSpanX: 2,
  nextSpanY: 2,
  revision: 7,
}
const before = structuredClone(request)
const grown = applyWidgetResizeLayout(request)
deepStrictEqual(grown, {
  items: [pin, { ...widget, spanX: 2, spanY: 2 }, folder],
  slots: request.slots,
  revision: 8,
})
const shrunk = applyWidgetResizeLayout({ ...request, ...grown, nextSpanX: 1, nextSpanY: 1 })
deepStrictEqual(shrunk, { items: request.items, slots: request.slots, revision: 9 })
deepStrictEqual(request, before)
for (const invalid of [
  { nextSpanX: 3 },
  { slots: [null, 'widget:clock', null, null] },
  { slots: [null, null, 'widget:clock', null] },
  { slots: ['widget:clock', 'pin', null, null], dockKeys: ['folder:tools'] },
]) {
  assert(
    applyWidgetResizeLayout({ ...request, ...invalid }) === null,
    '拒绝越界或占用外层图标的缩放'
  )
}

console.log('widgetResizeLayout 测试通过')
