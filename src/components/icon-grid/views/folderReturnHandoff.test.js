import assert from 'node:assert/strict'
import test from 'node:test'
import { beginFolderReturnHandoff } from './folderReturnHandoff.ts'
import { folderTileOpacity } from './folderVisualPolicy.ts'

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

test('the real tile owns the last frame before and after removing the exit surface', () => {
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
  const material = { parentNode: null, nextSibling: null }
  const host = {
    style: {},
    appendChild(node) {
      node.parentNode = this
    },
  }
  const shell = {
    parentElement: tile,
    querySelector: () => material,
    insertBefore(node) {
      node.parentNode = this
    },
    offsetWidth: 64,
    offsetHeight: 64,
    isConnected: true,
    ownerDocument: { defaultView },
  }
  const handoff = beginFolderReturnHandoff(shell, host, dialog, false)
  const opacity = node => Number([...node.properties.values()][0])
  handoff.update()
  assert.equal(opacity(tile), 0)
  transform = 'near'
  handoff.update()
  assert.equal(opacity(tile), 0)
  assert.equal(dialog.properties.size, 0)
  assert.equal(material.parentNode, host)
  transform = 'none'
  handoff.update()
  assert.equal(material.parentNode, shell)
  assert.equal(opacity(tile), 1)
  assert.equal(opacity(dialog), 0)
  handoff.dispose()
  assert.equal(tile.properties.size, 0)
  assert.equal(dialog.properties.size, 0)
  const interrupted = beginFolderReturnHandoff(shell, host, dialog, false)
  interrupted.dispose()
  assert.equal(material.parentNode, shell)
  assert.equal(tile.properties.size, 0)
  assert.equal(folderTileOpacity(false, true), 'var(--folder-return-tile-opacity, 1)')
  assert.equal(folderTileOpacity(true, true), 0)
})
