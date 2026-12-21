import * as iconPreview from '../../../lib/iconPreview.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { HTMLProjectionNode, calcBoxDelta } from 'framer-motion/projection'
import * as metrics from '../domain/folderPreviewMetrics.ts'
import * as geometry from './folderTilePreviewGeometry.ts'
import * as motionPolicy from './folderResizeMotion.ts'
import * as visualPolicy from './folderVisualPolicy.ts'
import * as captions from './iconGridCaption.ts'
import * as types from '../../../types/index.ts'

const require = createRequire(import.meta.url)
const modules = {
  'react/jsx-runtime': require('react/jsx-runtime'),
  'lucide-react': require('lucide-react'),
  '../../../lib/iconPreview': iconPreview,
  '@/lib/i18n': { translate: value => value },
  '@/components/launchpad/useRunningAppStates': {
    useRunningAppState: id =>
      id === 'app-0' ? 'foreground' : ['app-8', 'app-15'].includes(id) ? 'background' : undefined,
  },
  'framer-motion': {
    motion: { div: 'div', span: 'span', button: 'button', img: 'img' },
    useReducedMotion: () => false,
    useTransform: (value, transform) => transform(value),
  },
  '../domain/folderPreviewMetrics': metrics,
  './folderTilePreviewGeometry': geometry,
  './folderResizeMotion': motionPolicy,
  './folderVisualPolicy': visualPolicy,
  './iconGridCaption': captions,
  './FolderChildPreviewAnchors': { FolderChildPreviewAnchors: 'preview-anchors' },
  '../../../types': types,
  '../hooks/useFolderResizeMotion': { useFolderResizeMotion: value => value },
  '../../icons/focusedItemMenuContext': { useItemMenuFocused: () => false },
  './FolderResizeHandle': { FolderResizeHandle: 'FolderResizeHandle' },
  './FolderDropReceiver': { FolderDropReceiver: 'FolderDropReceiver' },
}

function loadComponent(name) {
  const exports = {}
  runInNewContext(
    ts.transpileModule(readFileSync(new URL(`./${name}.tsx`, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText,
    {
      exports,
      require: name => {
        assert.ok(name in modules, `Unexpected import: ${name}`)
        return modules[name]
      },
    }
  )
  return exports
}

const { RunningAppIndicator } = loadComponent('../../launchpad/RunningAppIndicator')
const { FolderChildIndicatorAnchor } = loadComponent('FolderChildIndicatorAnchor')
modules['@/components/launchpad/RunningAppIndicator'] = { RunningAppIndicator }
modules['./FolderChildIndicatorAnchor'] = { FolderChildIndicatorAnchor }
const { FolderTilePreview } = loadComponent('FolderTilePreview')
modules['./FolderTilePreview'] = { FolderTilePreview }
const { FolderTileContents } = loadComponent('FolderTileContents')

function collect(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => collect(child, predicate))
  if (!node?.props) return []
  return [...(predicate(node) ? [node] : []), ...collect(node.props.children, predicate)]
}

function fixture(size, count, options = {}) {
  const [cols, rows] = size.split('x').map(Number)
  const events = []
  const props = {
    folder: {
      kind: 'folder',
      id: 'folder-test',
      name: '工具',
      size,
      children: Array.from({ length: count }, (_, index) => ({
        kind: 'icon',
        key: `app-${index}`,
        icon: {
          name: `应用 ${index}`,
          id: `app-${index}`,
          path: `C:/Apps/app-${index}.exe`,
          icon_base64: options.withImage ? `original-image-${index}` : undefined,
        },
      })),
    },
    span: { cols, rows },
    slotWidth: 96,
    slotHeight: 110,
    gridGap: 12,
    titleLineCount: 'two',
    folderPreview: false,
    folderOpen: false,
    sharedLayoutActive: false,
    selectionMode: false,
    rtl: false,
    reducedMotion: false,
    ...options,
    onOpenFolder: id => events.push(['folder', id]),
    onLaunchIcon: path => events.push(['app', path]),
  }
  props.metrics = visualPolicy.getDesktopFolderTileMetrics({ ...props, folderSize: size })
  const body = FolderTileContents(props)
  const preview = FolderTilePreview(props)
  const buttons = collect(preview, node => node.props['data-folder-preview-key']).map(node =>
    node.type(node.props)
  )
  return { props, body, buttons, preview, events }
}

function click(button, body) {
  let stopped = false
  const event = {
    currentTarget: { closest: () => null },
    stopPropagation: () => {
      stopped = true
    },
  }
  button.props.onClick(event)
  if (!stopped) body.props.onClick(event)
  assert.equal(stopped, true, 'a preview click must not also open the parent folder')
}

test('a full shortcut in layout preview opens the folder and allows dragging the folder', () => {
  const { buttons, props, events } = fixture('2x2', 5)
  const currentTarget = { closest: selector => selector === '[data-layout-preview]' ? {} : null }
  buttons[0].props.onPointerDown({ currentTarget, stopPropagation: assert.fail })
  buttons[0].props.onClick({ currentTarget, stopPropagation() {} })
  assert.deepEqual(events, [['folder', props.folder.id]])
})

test('folder shell keeps its shared layout source mounted before and during opening', () => {
  const closed = fixture('1x1', 6, { sharedLayoutActive: false }).body
  const opened = fixture('1x1', 6, { sharedLayoutActive: true, folderOpen: true }).body
  const getShell = body => collect(body, node => node.props['data-folder-body-hitbox'])[0]
  const closedShell = getShell(closed)
  const openedShell = getShell(opened)
  const sharedLayoutId = visualPolicy.getFolderSharedLayoutId('folder-test')
  assert.equal(closedShell.props.layoutId, sharedLayoutId)
  assert.equal(openedShell.props.layoutId, sharedLayoutId)
  assert.equal(closedShell.props.layoutCrossfade, false)
  assert.equal(openedShell.props.layoutCrossfade, false)
  assert.equal(closedShell.props.layout, undefined)
  assert.equal(openedShell.props.layout, undefined)
})

test('folder thumbnails and title only project independently during modal open and return', () => {
  for (const sharedLayoutActive of [false, true]) {
    for (const withImage of [false, true]) {
      const { body, buttons, preview } = fixture('2x2', 16, { sharedLayoutActive, withImage })
      const shell = collect(body, node => node.props['data-folder-body-hitbox'])[0]
      const title = collect(body, node => node.props.name === '工具')[0]
      const projection = sharedLayoutActive ? visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION : null
      for (const node of [shell, title.type(title.props)]) {
        assert.ok(node.props.layoutId)
        if (projection) assert.equal(node.props.transition, projection)
        else assert.equal(node.props.transition.duration, 0)
      }
      for (const button of buttons) {
        const child = button.props.children
        const [image, anchors] = child.type(child.props).props.children
        assert.ok(image.props.layoutId)
        if (projection) assert.equal(image.props.transition, projection)
        else assert.equal(image.props.transition.duration, 0)
        assert.equal(anchors.props.reducedMotion, !sharedLayoutActive)
      }
      assert.equal(preview.props.transition, motionPolicy.FOLDER_RESIZE_TRANSITION)
    }
  }
})

test('folder return destinations include their offsets in layout rather than a second transform', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const { body, props } = fixture(size, 6)
    const shell = collect(body, node => node.props['data-folder-body-hitbox'])[0]
    const { style } = shell.props
    assert.equal(style.x, undefined)
    assert.equal(style.y, undefined)
    assert.equal(style.left, (props.metrics.footprintWidth - props.metrics.shapeWidth) / 2)
    assert.equal(
      style.top,
      types.ICON_GRID_TILE_PADDING_Y + (props.metrics.bodyHeight - props.metrics.shapeHeight) / 2
    )
  }
})

test('Motion finds the shell snapshot on first open and returns to the same shell on close', () => {
  const { body } = fixture('1x1', 6, { sharedLayoutActive: false })
  const shell = collect(body, node => node.props['data-folder-body-hitbox'])[0]
  const root = new HTMLProjectionNode({}, null)
  const source = new HTMLProjectionNode({}, root)
  source.setOptions({ layoutId: shell.props.layoutId, crossfade: shell.props.layoutCrossfade })
  source.mount({ style: {} })
  const layoutId = visualPolicy.getFolderSharedLayoutId('folder-test')
  assert.equal(root.sharedNodes.get(layoutId)?.lead, source)
  const box = { x: { min: 40, max: 100 }, y: { min: 80, max: 140 } }
  source.snapshot = { layoutBox: box, measuredBox: box, latestValues: {}, source: source.id }
  const panel = new HTMLProjectionNode({ opacity: 1 }, root)
  panel.setOptions({ layoutId, crossfade: false })
  panel.mount({ style: {} })
  assert.equal(panel.resumeFrom, source)
  assert.equal(panel.snapshot.layoutBox, box)
  assert.equal(source.isVisible, false, 'only one material samples the backdrop during handoff')
  const expanded = { x: { min: 190, max: 810 }, y: { min: 230, max: 430 } }
  panel.layout = { layoutBox: expanded, source: panel.id }
  const delta = { x: {}, y: {} }
  calcBoxDelta(delta, expanded, box)
  panel.setAnimationOrigin(delta)
  for (const progress of [0, 250, 500, 950, 999, 1000]) {
    panel.mixTargetDelta(progress)
    assert.equal(panel.animationValues.opacity, 1, 'live blur must never gain an opacity root')
    assert.equal(panel.animationValues.opacityExit, undefined)
  }
  panel.snapshot = {
    layoutBox: expanded,
    measuredBox: expanded,
    latestValues: {},
    source: panel.id,
  }
  panel.isPresent = false
  assert.equal(panel.relegate(), true)
  assert.equal(root.sharedNodes.get(layoutId).lead, source)
  assert.equal(source.isVisible, true)
  assert.equal(panel.isVisible, false, 'the independent return surface owns the closing flight')
  source.layout = { layoutBox: box, source: source.id }
  calcBoxDelta(delta, box, expanded)
  source.setAnimationOrigin(delta)
  for (const progress of [0, 250, 500, 950, 999, 1000]) {
    source.mixTargetDelta(progress)
    assert.equal(source.animationValues.opacity ?? 1, 1)
    assert.equal(source.animationValues.opacityExit, undefined)
  }
})

test('drag replicas cannot take over the shell or artwork return destinations', () => {
  const { body, buttons } = fixture('2x2', 6, { sharedLayoutSource: false })
  const shell = collect(body, node => node.props['data-folder-body-hitbox'])[0]
  assert.equal(shell.props.layoutId, undefined)
  const artworks = buttons.map(button => button.props.children)
  assert.equal(artworks.length, 6)
  for (const artwork of artworks) {
    const [image, anchor] = artwork.type(artwork.props).props.children
    assert.equal(image.props.layoutId, undefined)
    assert.equal(anchor.props.artworkLayoutId, undefined)
  }
})

test('dragging a preview child keeps the overflow artwork mounted under the modal', () => {
  for (const size of ['2x2', '1x1', '2x1', '1x2']) {
    const { props, buttons } = fixture(size, 18, { withImage: true, sharedLayoutActive: true })
    const boundary = buttons.findIndex(button => button.props.disabled)
    const child = props.folder.children[boundary]
    const artworkFor = children => {
      const preview = FolderTilePreview({ ...props, folder: { ...props.folder, children } })
      const [shortcut] = collect(
        preview,
        node => node.props['data-folder-preview-key'] === child.key
      )
      const artwork = shortcut.type(shortcut.props).props.children
      return { shortcut, image: artwork.type(artwork.props).props.children[0] }
    }

    // Removing an earlier child promotes the first overflow item into the preview.
    // A new Motion element with the same layoutId would take the lead from the modal.
    const before = artworkFor(props.folder.children)
    const during = artworkFor(props.folder.children.slice(1))
    assert.equal(before.image.props.src, undefined)
    assert.ok(during.image.props.src)
    assert.equal(during.shortcut.key, before.shortcut.key)
    assert.equal(during.image.props.layoutId, before.image.props.layoutId)
    assert.equal(during.image.type, before.image.type)
    assert.equal(during.image.key, before.image.key)
  }
})

test('only expanded direct shortcuts expose the running state on the preview', () => {
  for (const size of ['1x1', '2x2']) {
    const { buttons } = fixture(size, 6)
    const shortcut = buttons[0]
    const artwork = shortcut.props.children
    const mark = collect(artwork.type(artwork.props), node => node.type === RunningAppIndicator)[0]
    assert.equal(mark?.props.state, size === '2x2' ? 'foreground' : undefined)
    assert.equal(shortcut.props['aria-description'], size === '2x2' ? '前台运行' : undefined)
  }
})

test('running bars share the icon flight even when the miniature has no visible bar', () => {
  for (const [size, index, visible] of [
    ['2x2', 0, true],
    ['1x1', 0, false],
    ['2x2', 8, false],
    ['2x2', 15, false],
  ]) {
    for (const reducedMotion of [true, false]) {
      const { buttons } = fixture(size, 16, { reducedMotion, sharedLayoutActive: true })
      const child = buttons[index].props.children
      const [artwork, , mark] = child.type(child.props).props.children
      const preview = mark.type(mark.props)
      const id = visualPolicy.getFolderChildIndicatorLayoutId(artwork.props.layoutId)
      const modal = RunningAppIndicator({ state: 'foreground', layoutId: id, style: { top: 52 } })
      assert.notEqual(id, artwork.props.layoutId)
      assert.equal(preview.props.layoutId, modal.props.layoutId)
      assert.equal(
        preview.props['data-folder-return-artwork'],
        modal.props['data-folder-open-artwork']
      )
      assert.equal(preview.props['data-folder-hidden-artwork-anchor'], visible ? undefined : true)
      assert.equal(preview.props.style.opacity, visible ? undefined : 0)
      assert.equal(preview.props.transition.duration, artwork.props.transition.duration)
      assert.equal(preview.props.layoutCrossfade, true)
      if (reducedMotion) assert.equal(preview.props.transition.duration, 0)
      else assert.equal(preview.props.transition, visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION)
    }
  }
  const { buttons } = fixture('1x1', 16)
  const idle = buttons[1].props.children
  const idleAnchor = idle.type(idle.props).props.children[2]
  assert.equal(idleAnchor.type(idleAnchor.props), null)
  const replica = fixture('2x2', 16, { sharedLayoutSource: false }).buttons[0].props.children
  const replicaMark = replica.type(replica.props).props.children[2]
  assert.equal(replicaMark.props.layoutId, undefined)
})

test('a running bar leaving a compact folder travels and grows before the icon settles', () => {
  const child = fixture('1x1', 4, { withImage: true }).buttons[0].props.children
  const wrapper = child.type(child.props)
  const mark = wrapper.props.children[2]
  const anchor = mark.type(mark.props).props
  const modal = RunningAppIndicator({
    state: 'foreground',
    style: { top: 52 },
    layoutId: visualPolicy.getFolderChildIndicatorLayoutId(
      wrapper.props.children[0].props.layoutId
    ),
  }).props
  const root = new HTMLProjectionNode({}, null)
  const small = { x: { min: 69, max: 71 }, y: { min: 100, max: 101 } }
  const large = { x: { min: 313, max: 327 }, y: { min: 260, max: 265 } }
  const preview = new HTMLProjectionNode({ opacity: anchor.style.opacity }, root)
  preview.setOptions({ layoutId: anchor.layoutId, crossfade: anchor.layoutCrossfade })
  preview.mount({ style: {} })
  preview.snapshot = {
    layoutBox: small,
    measuredBox: small,
    latestValues: { opacity: 0 },
    source: preview.id,
  }
  const bar = new HTMLProjectionNode({ opacity: 1 }, root)
  bar.setOptions({ layoutId: modal.layoutId, crossfade: modal.layoutCrossfade })
  bar.mount({ style: {} })
  bar.layout = { layoutBox: large, source: bar.id }
  assert.equal(bar.resumeFrom, preview)
  const delta = { x: {}, y: {} }
  calcBoxDelta(delta, large, small)
  bar.setAnimationOrigin(delta)
  bar.mixTargetDelta(250)
  assert.ok(bar.animationValues.opacity > 0)
  assert.equal(320 + bar.targetDelta.x.translate, 70 * 0.75 + 320 * 0.25)
  assert.equal(14 * bar.targetDelta.x.scale, 2 * 0.75 + 14 * 0.25)
  bar.mixTargetDelta(1000)
  assert.equal(bar.targetDelta.y.translate, 0)
  assert.equal(bar.targetDelta.x.scale, 1)
})

test('the modal artwork remains projectable while the measured desktop destination is transparent', () => {
  for (const size of ['1x1', '2x1']) {
    const { buttons } = fixture(size, 6)
    const artwork = buttons[0].props.children
    const wrapper = artwork.type(artwork.props)
    const shared = wrapper.props.children[0].props
    const root = new HTMLProjectionNode({}, null)
    const source = new HTMLProjectionNode({}, root)
    source.setOptions({ layoutId: shared.layoutId, crossfade: shared.layoutCrossfade })
    source.mount({ style: {} })
    const small = {
      x: { min: 40, max: 40 + wrapper.props.style.width },
      y: { min: 80, max: 80 + wrapper.props.style.height },
    }
    source.layout = { layoutBox: small, source: source.id }
    source.snapshot = {
      layoutBox: small,
      measuredBox: small,
      latestValues: {},
      source: source.id,
    }
    const modal = new HTMLProjectionNode({}, root)
    modal.setOptions({ layoutId: shared.layoutId, crossfade: false })
    modal.mount({ style: {} })
    assert.equal(source.isVisible, false)

    // This can be a fully expanded or interrupted position; the desktop lead
    // resumes from the last painted modal bounds in either case.
    const expanded = { x: { min: 300, max: 348 }, y: { min: 240, max: 288 } }
    modal.snapshot = {
      layoutBox: expanded,
      measuredBox: expanded,
      latestValues: {},
      source: modal.id,
    }
    modal.isPresent = false
    assert.equal(modal.relegate(), true)
    assert.equal(source.resumeFrom, modal)
    assert.equal(modal.isVisible, true, 'Motion must continue updating the modal artwork on exit')
    for (const active of [true, false]) {
      const { body } = fixture(size, 6, { folderOpen: false, sharedLayoutActive: active })
      const wrapper = body.props.children[0].props
      assert.equal(wrapper.style?.opacity, undefined)
      assert.equal(wrapper.className.includes('--folder-return-visibility'), active)
    }
    assert.equal(source.snapshot.layoutBox, expanded)

    const delta = { x: {}, y: {} }
    calcBoxDelta(delta, small, expanded)
    source.setAnimationOrigin(delta)
    source.mixTargetDelta(0)
    assert.ok(Math.abs(source.targetDelta.x.translate) > 0)
    assert.ok(source.targetDelta.x.scale > 1)
    source.mixTargetDelta(1000)
    for (const axis of ['x', 'y']) {
      assert.equal(source.targetDelta[axis].translate, 0)
      assert.equal(source.targetDelta[axis].scale, 1)
    }
  }
})

test('every overflow child has an invisible source and a visible moving return copy', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const { buttons } = fixture(size, 40, { withImage: true })
    assert.equal(buttons.length, 40, 'children after index 12 also need shared destinations')
    const ids = new Set()
    for (const [index, button] of buttons.entries()) {
      const wrapper = button.props.children.type(button.props.children.props)
      const [artwork, caption] = wrapper.props.children
      ids.add(artwork.props.layoutId)
      assert.equal(caption.props.artworkLayoutId, artwork.props.layoutId)
      if (!button.props.disabled) continue
      assert.equal(
        button.props.animate.opacity,
        1,
        'a transparent ancestor would suppress the return'
      )
      assert.equal(button.props.style.pointerEvents, 'none')
      assert.equal(artwork.props['data-folder-hidden-artwork-anchor'], true)
      assert.equal(artwork.props.src, undefined, 'hidden sources do not decode duplicate bitmaps')
      assert.equal(artwork.props.style.opacity, 0)
      assert.equal(artwork.props.layoutCrossfade, true)

      const root = new HTMLProjectionNode({}, null)
      const source = new HTMLProjectionNode({ opacity: 0 }, root)
      source.setOptions({ layoutId: artwork.props.layoutId, crossfade: true })
      source.mount({ style: {} })
      const small = { x: { min: 40, max: 48 }, y: { min: 80, max: 88 } }
      source.layout = { layoutBox: small, source: source.id }
      source.snapshot = {
        measuredBox: small,
        layoutBox: small,
        latestValues: { opacity: 0 },
        source: source.id,
      }
      const modal = new HTMLProjectionNode({ opacity: 1 }, root)
      modal.setOptions({ layoutId: artwork.props.layoutId, crossfade: true })
      modal.mount({ style: {} })
      const big = { x: { min: 300 + index, max: 348 + index }, y: { min: 240, max: 288 } }
      modal.layout = { layoutBox: big, source: modal.id }
      const delta = { x: {}, y: {} }
      calcBoxDelta(delta, big, small)
      modal.setAnimationOrigin(delta)
      modal.mixTargetDelta(250)
      assert.ok(modal.targetDelta.x.translate !== 0)
      assert.ok(modal.animationValues.opacity > 0, 'overflow artwork appears during entry')
      modal.snapshot = {
        measuredBox: big,
        layoutBox: big,
        latestValues: { opacity: 1 },
        source: modal.id,
      }
      modal.isPresent = false
      assert.equal(modal.relegate(), true)
      assert.equal(modal.isVisible, true, 'the modal copy must paint the shrinking return')
      calcBoxDelta(delta, small, big)
      source.setAnimationOrigin(delta)
      source.mixTargetDelta(750)
      assert.ok(source.targetDelta.y.translate !== 0)
      assert.ok(source.animationValues.opacityExit > 0 && source.animationValues.opacityExit < 1)
      source.mixTargetDelta(1000)
      assert.equal(source.animationValues.opacityExit, 0)
    }
    assert.equal(ids.size, 40)
  }
})

test('preview flights use actual artwork bounds without transformed ancestors at every size', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    for (const rtl of [false, true]) {
      const { props, buttons } = fixture(size, 12, { rtl })
      const slots = geometry.getFolderTilePreviewGeometry({
        folderSize: size,
        childCount: 12,
        width: props.metrics.shapeWidth,
        height: props.metrics.shapeHeight,
        panelBase: props.metrics.panelBase,
        rtl,
      }).icons
      buttons.forEach((button, index) => {
        const artwork = button.props.children.type(button.props.children.props)
        assert.equal(artwork.props.layoutId, undefined)
        assert.equal(artwork.props.children[0].props.layoutCrossfade, true)
        const anchor = artwork.props.children[1]
        assert.equal(anchor.type, 'preview-anchors')
        assert.equal(anchor.props.artworkLayoutId, artwork.props.children[0].props.layoutId)
        assert.equal(anchor.props.artworkSize, artwork.props.style.width)
        for (const key of ['x', 'y', 'scale']) {
          assert.equal(button.props.animate[key], undefined)
          assert.equal(artwork.props.style[key], undefined)
        }
        const { width, height, left, top } = artwork.props.style
        assert.equal(width, height)
        assert.equal(left + width / 2, slots[index].size / 2)
        assert.equal(top + height / 2, slots[index].size / 2)
      })
    }
  }
})

test('bitmap preview flights register the original image itself, never a differently sized wrapper', () => {
  for (const size of ['1x1', '2x1']) {
    const { buttons } = fixture(size, 12, { withImage: true })
    buttons.forEach((button, index) => {
      const wrapper = button.props.children.type(button.props.children.props)
      const image = wrapper.props.children[0]
      if (!button.props.disabled) {
        assert.equal(image.type, 'img')
        assert.equal(image.props.src, `original-image-${index}`)
      } else {
        assert.equal(image.props['data-folder-hidden-artwork-anchor'], true)
        assert.equal(image.props.style.opacity, 0)
      }
      assert.equal(
        image.props.layoutId,
        visualPolicy.getFolderChildSharedLayoutId('folder-test', `app-${index}`)
      )
      assert.equal(image.props.layoutCrossfade, true)
      assert.equal(wrapper.props.layoutId, undefined)
    })
  }
})

test('header keeps a fixed shape while traveling from the folder label', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const { body } = fixture(size, 6, { folderOpen: true, sharedLayoutActive: true })
    const title = collect(
      body,
      node => typeof node.type === 'function' && node.props.name === '工具'
    )[0]
    const hiddenTileLayer = body.props.children[0]
    assert.match(hiddenTileLayer.props.className, /\binvisible\b/)
    assert.ok(body.props.children.includes(title), 'shared title stays outside the tile layer')
    assert.equal(
      collect(hiddenTileLayer, node => node === title).length,
      0,
      'opening may hide the tile artwork without hiding the shared title source'
    )
    const header = title.type(title.props)
    assert.equal(header.props.layoutId, visualPolicy.getFolderHeaderSharedLayoutId('folder-test'))
    assert.equal(header.props.layout, undefined)
    assert.equal(header.props.layoutCrossfade, true)
    assert.equal(header.props.transition, visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION)
    assert.match(header.props.className, /w-\[240px\]/)
    assert.match(header.props.className, /h-8/)
    assert.ok(Number.isFinite(header.props.style.left))
    assert.ok(Number.isFinite(header.props.style.top))
  }
})

test('folder title projection translates both ways without scaling its fixed bounds', () => {
  const layoutId = visualPolicy.getFolderHeaderSharedLayoutId('flight')
  const closed = { x: { min: 100, max: 340 }, y: { min: 300, max: 332 } }
  const expanded = { x: { min: 380, max: 620 }, y: { min: 180, max: 212 } }
  for (const [from, to] of [
    [closed, expanded],
    [expanded, closed],
  ]) {
    const root = new HTMLProjectionNode({}, null)
    const source = new HTMLProjectionNode({}, root)
    source.setOptions({ layoutId, crossfade: true })
    source.mount({ style: {} })
    source.layout = { layoutBox: from, source: source.id }
    source.snapshot = {
      layoutBox: from,
      measuredBox: from,
      latestValues: {},
      source: source.id,
    }

    const target = new HTMLProjectionNode({}, root)
    target.setOptions({ layoutId, crossfade: true })
    target.mount({ style: {} })
    target.layout = { layoutBox: to, source: target.id }
    target.snapshot = {
      layoutBox: to,
      measuredBox: to,
      latestValues: {},
      source: target.id,
    }
    const delta = { x: {}, y: {} }
    calcBoxDelta(delta, to, from)
    target.setAnimationOrigin(delta)

    for (const progress of [0, 250, 500, 750, 1000]) {
      target.mixTargetDelta(progress)
      assert.equal(target.targetDelta.x.scale, 1)
      assert.equal(target.targetDelta.y.scale, 1)
      if (progress === 250) {
        assert.notEqual(target.targetDelta.x.translate, 0)
        assert.notEqual(target.targetDelta.y.translate, 0)
      }
    }
    assert.equal(target.targetDelta.x.translate, 0)
    assert.equal(target.targetDelta.y.translate, 0)
  }
})

test('folder title anchors align each title line count with the standard icon title row', () => {
  for (const titleLineCount of ['one', 'two']) {
    const { body, props } = fixture('1x1', 6, { titleLineCount })
    const [anchor] = collect(
      body,
      node => node.props.layoutId === visualPolicy.getFolderHeaderSharedLayoutId(props.folder.id)
    )
    const title = anchor.type(anchor.props)
    const titleHeight = types.getIconGridTitleHeight(titleLineCount)
    const expectedTop = props.slotHeight - types.ICON_GRID_TILE_PADDING_Y - titleHeight

    assert.match(title.props.className, /h-8/)
    assert.match(title.props.className, /items-start/)
    assert.equal(title.props.style.top, expectedTop)
    const [button] = collect(title, node => node.props['aria-label'] === props.folder.name)
    const caption = button.props.children
    assert.equal(caption.type, 'span')
    assert.match(button.props.className, /\bflex\b.*\bitems-start\b.*\bpy-0\b/)
    assert.equal(caption.props.style.height, titleHeight)
  }
})

for (const size of ['1x2', '2x1', '2x2']) {
  for (const rtl of [false, true]) {
    test(`${size} ${rtl ? 'RTL' : 'LTR'}: full icons launch apps, overflow miniatures open the folder`, () => {
      const capacity = size === '2x2' ? 9 : 3
      for (const count of [1, capacity, capacity + 1, capacity + 5]) {
        const { props, body, buttons, events } = fixture(size, count, { rtl })
        const directCount = Math.min(count, count > capacity ? capacity - 1 : capacity)
        buttons.forEach((button, index) => {
          if (button.props.disabled) {
            assert.equal(button.props['aria-hidden'], true)
            assert.equal(button.props.style.pointerEvents, 'none')
            return
          }
          events.length = 0
          click(button, body)
          const direct = index < directCount
          assert.deepEqual(events, [
            direct ? ['app', props.folder.children[index].icon.path] : ['folder', props.folder.id],
          ])
          assert.equal(
            button.props['aria-label'],
            direct ? props.folder.children[index].icon.name : props.folder.name
          )
          let pressStopped = false
          button.props.onPointerDown({
            currentTarget: { closest: () => null },
            stopPropagation: () => {
              pressStopped = true
            },
          })
          assert.equal(
            pressStopped,
            direct,
            'direct app presses must not start dragging the whole folder'
          )
        })
      }
    })
  }
}

test('close-control return anchors stay fixed-size and centered on every folder shell', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const { body, props } = fixture(size, 6)
    const close = collect(body, node => node.props['data-folder-close-anchor'])[0]
    assert.equal(close.props.layoutId, visualPolicy.getFolderCloseSharedLayoutId('folder-test'))
    assert.equal(close.props.layout, 'position')
    assert.equal(close.props.layoutCrossfade, true)
    assert.equal(close.props.style.width, 32)
    assert.equal(close.props.style.height, 32)
    assert.equal(close.props.style.opacity, 0)
    assert.equal(
      close.props.style.left + close.props.style.width / 2,
      props.metrics.footprintWidth / 2
    )
    assert.equal(
      close.props.style.top + close.props.style.height / 2,
      types.ICON_GRID_TILE_PADDING_Y + props.metrics.bodyHeight / 2
    )
  }
})

test('compact folder miniatures and selection mode never launch applications', () => {
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const { body, buttons, events } = fixture(size, 12, { selectionMode: size !== '1x1' })
    for (const button of buttons.filter(button => !button.props.disabled)) click(button, body)
    assert.ok(events.length > 0)
    assert.ok(events.every(([action]) => action === 'folder'))
  }
})

test('folder gaps, unused stack positions and the title keep opening the folder', () => {
  for (const count of [0, 2, 10]) {
    const { body, preview, events } = fixture('2x2', count)
    assert.match(preview.props.className, /pointer-events-none/)
    for (const holder of collect(preview, node => node.type === 'span')) {
      assert.equal(holder.props['aria-hidden'], 'true')
      assert.equal(holder.props.onClick, undefined)
    }
    body.props.onClick({ stopPropagation() {} })
    assert.deepEqual(events, [['folder', 'folder-test']])
    const [titleComponent] = collect(
      body,
      node => typeof node.type === 'function' && node.props.name === '工具'
    )
    const title = titleComponent.type(titleComponent.props)
    assert.equal(title.type, 'span')
    assert.equal(title.props.children.type, 'button')
    assert.equal(title.props.children.props['aria-label'], '工具')
    assert.equal(
      title.props.children.props.onClick,
      undefined,
      'title clicks bubble to the folder body'
    )
  }
})
