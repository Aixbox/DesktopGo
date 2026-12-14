import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { HTMLProjectionNode, calcBoxDelta } from 'framer-motion/projection'
import * as metrics from '../domain/folderPreviewMetrics.ts'
import * as tileMetrics from './iconTileMetrics.ts'
import * as policy from './folderVisualPolicy.ts'
import * as types from '../../../types/index.ts'

const require = createRequire(import.meta.url)
let store = { iconSize: 'medium', titleLineCount: 'two' }
const modules = {
  'react/jsx-runtime': require('react/jsx-runtime'),
  'framer-motion': { motion: { span: 'span' } },
  '../../../stores/iconStore': { useIconStore: select => select(store) },
  '../../../types': types,
  '../domain/folderPreviewMetrics': metrics,
  './folderVisualPolicy': policy,
  './iconTileMetrics': tileMetrics,
}
const exports = {}
runInNewContext(
  ts.transpileModule(
    readFileSync(new URL('./FolderChildPreviewAnchors.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }
  ).outputText,
  {
    exports,
    require: name => {
      assert.ok(name in modules, name)
      return modules[name]
    },
  }
)
const Anchors = exports.FolderChildPreviewAnchors
const box = (left, top, width, height) => ({
  x: { min: left, max: left + width },
  y: { min: top, max: top + height },
})
const snapshot = (bounds, node) => ({
  measuredBox: bounds,
  layoutBox: bounds,
  latestValues: { ...node.latestValues },
  source: node.id,
})
const assertNear = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`)

test('caption endpoints keep artwork alignment for every icon size, line count and fallback glyph', () => {
  for (const [iconSize, config] of Object.entries(types.ICON_SIZE_CONFIG)) {
    for (const titleLineCount of ['one', 'two'])
      for (const hasImage of [false, true]) {
        store = { iconSize, titleLineCount }
        const artworkSize = hasImage ? config.imgSize : 32
        for (const previewSize of [5, 13, 30, 48]) {
          const [node, badge] = Anchors({
            artworkLayoutId: 'child',
            artworkSize: previewSize,
            hasImage,
            reducedMotion: false,
          }).props.children
          assert.equal(badge, null)
          const { left, top, width, height } = node.props.style
          const scale = previewSize / artworkSize
          assertNear(left + width / 2, previewSize / 2)
          assertNear(top / scale, (config.imgSize + artworkSize) / 2 + types.ICON_GRID_TITLE_GAP)
          assertNear(width / scale, config.containerWidth)
          assertNear(height / scale, types.getIconGridTitleHeight(titleLineCount))
          assert.equal(node.props.layoutId, policy.getFolderChildLabelLayoutId('child'))
          assert.equal(node.props.layoutCrossfade, true)
          assert.equal(node.props.transition, policy.FOLDER_SHARED_LAYOUT_TRANSITION)
        }
      }
  }
})

test('selection badges keep their top-right position relative to every bitmap and fallback', () => {
  for (const [iconSize, config] of Object.entries(types.ICON_SIZE_CONFIG)) {
    store = { iconSize, titleLineCount: 'two', selectionMode: true }
    for (const hasImage of [false, true]) {
      const fullSize = hasImage ? config.imgSize : 32
      for (const previewSize of [5, 13, 30, 48]) {
        const [label, badge] = Anchors({
          artworkLayoutId: 'child',
          artworkSize: previewSize,
          hasImage,
          reducedMotion: false,
        }).props.children
        const { right, top, width, height, opacity } = badge.props.style
        const scale = previewSize / fullSize
        assertNear((previewSize / 2 - right) / scale, config.containerWidth / 2 - 2)
        assertNear(
          (previewSize / 2 - top) / scale,
          types.ICON_GRID_TILE_PADDING_Y + config.imgSize / 2 - 2
        )
        assertNear(width / scale, 16)
        assertNear(height / scale, 16)
        assert.equal(opacity, 0)
        assert.equal(badge.props.layoutId, policy.getFolderChildSelectionLayoutId('child'))
        assert.notEqual(badge.props.layoutId, label.props.layoutId)
        assert.equal(badge.props.layoutCrossfade, true)
        assert.equal(badge.props.transition, policy.FOLDER_SHARED_LAYOUT_TRANSITION)
      }
    }
  }
})

test('captions and badges travel with artwork and fade when an opening is reversed', () => {
  store = { iconSize: 'medium', titleLineCount: 'two', selectionMode: true }
  const config = types.ICON_SIZE_CONFIG.medium
  for (const hasImage of [false, true]) {
    const artworkSize = hasImage ? config.imgSize : 32
    for (const previewSize of [8, 28]) {
      const [caption, badge] = Anchors({
        artworkLayoutId: `child-${hasImage}-${previewSize}`,
        artworkSize: previewSize,
        hasImage,
        reducedMotion: false,
      }).props.children
      const scale = previewSize / artworkSize
      for (const anchor of [caption, badge]) {
        const style = anchor.props.style
        const left = style.left ?? previewSize - style.right - style.width
        const small = box(71.25 + left, 102.5 + style.top, style.width, style.height)
        const big = box(
          340.5 + left / scale,
          220.25 + style.top / scale,
          style.width / scale,
          style.height / scale
        )
        assertSharedFlight(anchor, small, big)
      }
    }
  }
})

function assertSharedFlight(anchor, small, big) {
  const root = new HTMLProjectionNode({}, null)
  const source = new HTMLProjectionNode({ opacity: 0 }, root)
  source.setOptions({
    layoutId: anchor.props.layoutId,
    crossfade: anchor.props.layoutCrossfade,
  })
  source.mount({ style: {} })
  source.layout = snapshot(small, source)
  source.snapshot = snapshot(small, source)
  const overlay = new HTMLProjectionNode({ opacity: 1 }, root)
  overlay.setOptions({ layoutId: anchor.props.layoutId, crossfade: true })
  overlay.mount({ style: {} })
  overlay.layout = snapshot(big, overlay)
  const delta = { x: {}, y: {} }
  calcBoxDelta(delta, big, small)
  overlay.setAnimationOrigin(delta)
  overlay.mixTargetDelta(250)
  assert.ok(overlay.animationValues.opacity > 0, 'overlay appears before the icon settles')
  for (const axis of ['x', 'y']) {
    const target = big[axis]
    const start = small[axis]
    const center = (target.min + target.max) / 2
    const { translate, scale } = overlay.targetDelta[axis]
    assertNear(center + translate, ((start.min + start.max) / 2) * 0.75 + center * 0.25)
    assertNear(
      (target.max - target.min) * scale,
      (start.max - start.min) * 0.75 + (target.max - target.min) * 0.25
    )
  }
  const mid = box(
    small.x.min * 0.75 + big.x.min * 0.25,
    small.y.min * 0.75 + big.y.min * 0.25,
    (small.x.max - small.x.min) * 0.75 + (big.x.max - big.x.min) * 0.25,
    (small.y.max - small.y.min) * 0.75 + (big.y.max - big.y.min) * 0.25
  )
  overlay.snapshot = snapshot(mid, overlay)
  overlay.isPresent = false
  assert.equal(overlay.relegate(), true)
  assert.equal(source.resumeFrom, overlay)
  assert.equal(overlay.isVisible, true, 'overlay stays visible during the return flight')
  calcBoxDelta(delta, small, mid)
  source.setAnimationOrigin(delta)
  source.mixTargetDelta(750)
  assert.ok(source.animationValues.opacityExit > 0 && source.animationValues.opacityExit < 1)
  assert.ok(Math.abs(source.targetDelta.y.translate) > 0, 'fade occurs during travel')
  source.mixTargetDelta(1000)
  assert.equal(source.animationValues.opacityExit, 0)
  assert.equal(source.targetDelta.x.translate, 0)
  assert.equal(source.targetDelta.y.scale, 1)
}

test('drag replicas have no overlay destinations and reduced motion has no extra delay', () => {
  store = { iconSize: 'medium', titleLineCount: 'two', selectionMode: true }
  assert.equal(
    Anchors({ artworkLayoutId: undefined, artworkSize: 12, hasImage: true, reducedMotion: false }),
    null
  )
  const anchors = Anchors({
    artworkLayoutId: 'reduced',
    artworkSize: 12,
    hasImage: true,
    reducedMotion: true,
  })
  for (const anchor of anchors.props.children) {
    assert.equal(anchor.props.transition.duration, 0)
    assert.equal(anchor.props.transition.delay, undefined)
  }
})
