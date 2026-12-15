import assert from 'node:assert/strict'
import test from 'node:test'
import { beginFolderReturnHandoff } from './folderReturnHandoff.ts'
import { folderTileVisibilityClass } from './folderVisualPolicy.ts'

function styledNode() {
  const properties = new Map()
  return {
    properties,
    style: {
      setProperty: properties.set.bind(properties),
      removeProperty: properties.delete.bind(properties),
    },
  }
}

test('the original glass stays in the tile throughout return, interruption and reduced motion', () => {
  let transform = 'far'
  const tile = styledNode(),
    dialog = styledNode()
  const defaultView = {
    getComputedStyle: () => ({ transform }),
    DOMMatrixReadOnly: class {
      constructor(value) {
        Object.assign(this, { a: 1, d: 1, e: value === 'far' ? 200 : 10, f: 0 })
      }
    },
  }
  const material = {
    cloneNode(deep) {
      assert.equal(deep, false)
      return { remove: () => (host.child = null) }
    },
  }
  const host = {
    child: null,
    style: {},
    appendChild(node) {
      this.child = node
      node.parentNode = this
    },
  }
  const shell = {
    parentElement: tile,
    querySelector: () => material,
    offsetWidth: 64,
    offsetHeight: 64,
    isConnected: true,
    ownerDocument: { defaultView },
  }
  material.parentNode = shell
  const handoff = beginFolderReturnHandoff(shell, host, dialog, false)
  const hidden = () => tile.properties.get('--folder-return-visibility') === 'hidden'
  handoff.update()
  assert.equal(hidden(), true)
  transform = 'near'
  handoff.update()
  assert.equal(hidden(), true)
  assert.equal(dialog.properties.size, 0)
  assert.equal(material.parentNode, shell)
  assert.ok(host.child)
  assert.notEqual(host.child, material)
  transform = 'none'
  handoff.update()
  assert.equal(material.parentNode, shell)
  assert.equal(hidden(), false)
  assert.equal(dialog.properties.get('opacity'), '0')
  handoff.dispose()
  assert.equal(host.child, null)
  assert.equal(tile.properties.size, 0)
  assert.equal(dialog.properties.size, 0)
  const interrupted = beginFolderReturnHandoff(shell, host, dialog, false)
  interrupted.dispose()
  assert.equal(host.child, null)
  assert.equal(material.parentNode, shell)
  assert.equal(tile.properties.size, 0)
  const immediate = beginFolderReturnHandoff(shell, host, dialog, true)
  assert.equal(host.child, null)
  assert.equal(hidden(), false)
  assert.equal(dialog.properties.get('opacity'), '0')
  immediate.dispose()
  assert.equal(tile.properties.size, 0)
  assert.equal(dialog.properties.size, 0)
  assert.equal(
    folderTileVisibilityClass(false, true),
    '[visibility:var(--folder-return-visibility,inherit)]'
  )
  assert.equal(folderTileVisibilityClass(true, true), 'invisible')
  assert.equal(folderTileVisibilityClass(false, false), '')
})
