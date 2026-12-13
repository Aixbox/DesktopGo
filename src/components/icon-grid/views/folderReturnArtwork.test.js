import assert from 'node:assert/strict'
import test from 'node:test'
import { mountFolderReturnArtwork } from './folderReturnArtwork.ts'

const rect = (left, top, width, height) => ({ left, top, width, height, bottom: top + height })
function source(key, top, preview, indicator = false) {
  return {
    dataset: { folderOpenArtwork: key },
    attributes: new Set(),
    getBoundingClientRect: () => rect(310, top, 48, 48),
    closest: selector => selector === '[data-folder-preview-visible]' && preview,
    setAttribute(name) {
      this.attributes.add(name)
    },
    removeAttribute(name) {
      this.attributes.delete(name)
    },
    cloneNode() {
      return {
        hasAttribute: name => indicator && name === 'data-app-indicator',
        style: { opacity: '0', visibility: 'hidden', transform: 'scale(.4)' },
        removeAttribute(name) {
          if (name === 'style') this.style = {}
        },
        remove() {
          this.removed = true
        },
      }
    },
  }
}

test('visible preview and overflow rows keep painted artwork until the return handoff', () => {
  const sources = [
    source('preview', 110, true),
    source('overflow', 350, false),
    source('offscreen', 500, false),
  ]
  let targetBox = rect(35, 60, 18, 18)
  const targets = sources.map(s => ({
    dataset: { folderReturnArtwork: s.dataset.folderOpenArtwork },
    hasAttribute: name =>
      name === 'data-folder-hidden-artwork-anchor' && s.dataset.folderOpenArtwork === 'overflow',
    cloneNode: () => s.cloneNode(),
    isConnected: true,
    getBoundingClientRect: () => targetBox,
  }))
  const copies = []
  const flight = mountFolderReturnArtwork(
    { appendChild: c => copies.push(c) },
    {
      querySelectorAll: () => sources,
      querySelector: () => ({ getBoundingClientRect: () => rect(300, 100, 240, 280) }),
    },
    { querySelectorAll: () => targets }
  )
  assert.equal(
    copies.length,
    3,
    'restore a missing preview slot after scrolling without painting its offscreen modal row'
  )
  flight.paint(rect(300, 100, 240, 280), true)
  assert.equal(copies[2].style.transform, 'scale(0)')
  assert.equal(copies[1].style.height, `${(48 / 280) * 100}%`)
  for (const [bounds, target] of [
    [rect(100, 80, 160, 160), rect(120, 192, 32, 32)],
    [rect(20, 50, 60, 60), rect(35, 65, 18, 18)],
  ]) {
    targetBox = target
    flight.paint(bounds, false)
    for (const copy of copies) {
      assert.equal(copy.style.opacity, undefined)
      assert.equal(copy.style.visibility, undefined)
      assert.equal(copy.style.top, `${((target.top - bounds.top) / bounds.height) * 100}%`)
      assert.equal(copy.removed, undefined)
    }
  }
  assert.equal(copies[0].style.zIndex, '1', 'preview stays above extras as their slots converge')
  flight.paint(rect(20, 50, 60, 60), false, 1)
  assert.equal(copies[1].style.transform, 'scale(0)')
  assert.equal(copies[2].style.transform, 'scale(1)')
  flight.dispose()
  assert.ok(copies.every(copy => copy.removed))
  assert.ok(sources.every(s => !s.attributes.has('data-folder-return-original')))
})

test('a running bar follows the projected icon from an interrupted opening through landing', () => {
  for (const compact of [true, false]) {
    const image = source('app', 110, true)
    const mark = source('app-running-indicator', 158, true, true)
    const bounds = rect(90, 50, 300, 200)
    // Closing begins midway through opening, not at the untransformed modal position.
    let artwork = rect(220, 100, 36, 36)
    let bar = rect(232, 137, 12, 4.5)
    image.getBoundingClientRect = () => artwork
    mark.getBoundingClientRect = () => bar
    const targets = [image, mark].map(node => ({
      dataset: { folderReturnArtwork: node.dataset.folderOpenArtwork },
      hasAttribute: name =>
        !compact && node === mark && name === 'data-folder-hidden-artwork-anchor',
      cloneNode: () => node.cloneNode(),
      isConnected: true,
      getBoundingClientRect: () => (node === image ? artwork : bar),
    }))
    const copies = []
    const flight = mountFolderReturnArtwork(
      { appendChild: copy => copies.push(copy) },
      { querySelectorAll: () => [image, mark], querySelector: () => null },
      { querySelectorAll: () => targets }
    )
    const [iconCopy, markCopy] = copies
    assert.ok(mark.attributes.has('data-folder-return-original'))
    assert.equal(markCopy.style.margin, '0')
    assert.equal(markCopy.style.transition, 'none')
    const center = copy => parseFloat(copy.style.left) + parseFloat(copy.style.width) / 2
    const assertAligned = () => {
      assert.ok(Math.abs(center(iconCopy) - center(markCopy)) < 1e-8)
      assert.equal(markCopy.style.top, `${((bar.top - bounds.top) / bounds.height) * 100}%`)
    }
    flight.paint(bounds, true)
    assertAligned()
    const start = markCopy.style.left
    artwork = rect(120, 75, 24, 24)
    bar = rect(127.5, 101, 9, 4)
    flight.paint(bounds, false, 0.5)
    assert.notEqual(markCopy.style.left, start)
    assertAligned()
    flight.paint(bounds, false, 1)
    assert.equal(markCopy.style.transform, compact ? undefined : 'scale(0)')
    flight.dispose()
    assert.equal(markCopy.removed, true)
    assert.ok(!mark.attributes.has('data-folder-return-original'))
  }
})
