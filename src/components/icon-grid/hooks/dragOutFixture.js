import assert from 'node:assert/strict'

export function createDragOutFixture(fixture, t, enabled = true) {
  const commands = [],
    order = []
  let receive, h
  h = fixture(
    t,
    {},
    {
      enabled: () => enabled,
      command: async (name, args) => {
        if (name === 'icon_drag_out_threshold') return [4, 4]
        commands.push([name, args])
      },
      listen: async (_, listener) => {
        receive = listener
        return () => {}
      },
      invoke: (id, handoff, anchor) => {
        assert.equal(id, 'file')
        assert.equal(anchor.x, 0.25)
        assert.equal(anchor.y, 0.25)
        assert.equal(h.viewport.hasPointerCapture(1), true)
        handoff()
        assert.equal(h.viewport.hasPointerCapture(1), false)
        order.push('OLE')
        return true
      },
    }
  )
  const endDrag = outcome => pointerId => {
    h.viewport.releasePointerCapture(pointerId)
    h.params.dragRef.current = null
    order.push(outcome)
  }
  h.controller.cancelDragFnRef.current = endDrag('cancel layout')
  h.controller.finishDragFnRef.current = endDrag('commit layout')
  h.render()
  return {
    ...h,
    commands,
    order,
    setEnabled(value) {
      enabled = value
      h.render()
    },
    notice: payload => receive({ payload }),
    candidate: () => commands.find(([name]) => name === 'register_icon_drag_out_watch')?.[1],
    press: () => h.downOnIcon({ id: 'file', drag_out_kind: 'file' }),
  }
}
