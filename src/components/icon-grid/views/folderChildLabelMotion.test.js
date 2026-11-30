import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { HTMLProjectionNode, calcBoxDelta } from 'framer-motion/projection'
import * as metrics from '../domain/folderPreviewMetrics.ts'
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
}
const exports = {}
runInNewContext(
  ts.transpileModule(
    readFileSync(new URL('./FolderChildLabelAnchor.tsx', import.meta.url), 'utf8'),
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
const Anchor = exports.FolderChildLabelAnchor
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
          const node = Anchor({
            artworkLayoutId: 'child',
            artworkSize: previewSize,
            hasImage,
            reducedMotion: false,
          })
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

test('captions travel with artwork before opening settles and fade while returning', () => {
  store = { iconSize: 'medium', titleLineCount: 'two' }
  const config = types.ICON_SIZE_CONFIG.medium
  for (const hasImage of [false, true])
    for (const previewSize of [8, 28]) {
      const anchor = Anchor({
        artworkLayoutId: `child-${hasImage}-${previewSize}`,
        artworkSize: previewSize,
        hasImage,
        reducedMotion: false,
      })
      const style = anchor.props.style
      const small = box(71.25 + style.left, 102.5 + style.top, style.width, style.height)
      const artworkSize = hasImage ? config.imgSize : 32
      const big = box(
        340.5 - config.containerWidth / 2 + artworkSize / 2,
        220.25 + (config.imgSize + artworkSize) / 2 + types.ICON_GRID_TITLE_GAP,
        config.containerWidth,
        types.getIconGridTitleHeight('two')
      )
      const root = new HTMLProjectionNode({}, null)
      const source = new HTMLProjectionNode({ opacity: 0 }, root)
      source.setOptions({
        layoutId: anchor.props.layoutId,
        crossfade: anchor.props.layoutCrossfade,
      })
      source.mount({ style: {} })
      source.layout = snapshot(small, source)
      source.snapshot = snapshot(small, source)
      const label = new HTMLProjectionNode({ opacity: 1 }, root)
      label.setOptions({ layoutId: anchor.props.layoutId, crossfade: true })
      label.mount({ style: {} })
      label.layout = snapshot(big, label)
      const delta = { x: {}, y: {} }
      calcBoxDelta(delta, big, small)
      label.setAnimationOrigin(delta)
      label.mixTargetDelta(250)
      assert.ok(label.animationValues.opacity > 0, 'text is visible while the icon is still moving')
      const d = label.targetDelta
      for (const axis of ['x', 'y']) {
        const target = big[axis],
          start = small[axis]
        const center = (target.min + target.max) / 2
        assertNear(center + d[axis].translate, ((start.min + start.max) / 2) * 0.75 + center * 0.25)
        assertNear(
          (target.max - target.min) * d[axis].scale,
          (start.max - start.min) * 0.75 + (target.max - target.min) * 0.25
        )
      }
      // Closing partway through opening resumes from the displayed geometry.
      const mid = box(
        small.x.min * 0.75 + big.x.min * 0.25,
        small.y.min * 0.75 + big.y.min * 0.25,
        style.width * 0.75 + config.containerWidth * 0.25,
        style.height * 0.75 + types.getIconGridTitleHeight('two') * 0.25
      )
      label.snapshot = snapshot(mid, label)
      label.isPresent = false
      assert.equal(label.relegate(), true)
      assert.equal(source.resumeFrom, label)
      assert.equal(
        label.isVisible,
        true,
        'exiting text continues drawing on its shared return path'
      )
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
})

test('drag replicas have no caption destination and reduced motion has no extra delay', () => {
  assert.equal(
    Anchor({ artworkLayoutId: undefined, artworkSize: 12, hasImage: true, reducedMotion: false }),
    null
  )
  const anchor = Anchor({
    artworkLayoutId: 'reduced',
    artworkSize: 12,
    hasImage: true,
    reducedMotion: true,
  })
  assert.equal(anchor.props.transition.duration, 0)
  assert.equal(anchor.props.transition.delay, undefined)
})
