import * as iconPreview from '../../../lib/iconPreview.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as transaction from '../domain/itemResizeTransaction.ts'
import { applyOuterDropFromSession } from '../domain/dropPolicy.ts'
import * as model from '../model.ts'
import * as dock from '../domain/dock.ts'
import * as gridItems from '../domain/gridItems.ts'
import * as gridGeometry from '../domain/gridGeometry.ts'
import * as topLevel from '../domain/topLevelLayout.ts'
import * as types from '../../../types/index.ts'
import * as iconBackground from '../../../lib/iconBackground.ts'
import * as metrics from '../views/iconTileMetrics.ts'
import * as captions from '../views/iconGridCaption.ts'
import * as visuals from '../views/folderVisualPolicy.ts'
import * as resizePolicy from '../domain/folderResizePolicy.ts'
import { GRID_GAP } from '../constants.ts'

const require = createRequire(import.meta.url)
function load(path, modules) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  runInNewContext(compiled, { exports, require: name => modules[name] ?? require(name) })
  return exports
}

function assertWorkspaceCaptionAlignment({ Icon, ResizableIcon, FolderTileContents }, store) {
  const { iconSize, titleLineCount } = store
  const { containerWidth } = types.ICON_SIZE_CONFIG[iconSize]
  const grid = {
    slotWidth: containerWidth,
    slotHeight: types.getIconGridRowHeight(iconSize, titleLineCount),
    gridGap: GRID_GAP,
    titleLineCount,
  }
  const oneCellTop = grid.slotHeight - 4 - (titleLineCount === 'one' ? 15 : 30)
  for (const cols of [1, 2]) {
    for (const rows of [1, 2]) {
      const size = `${cols}x${rows}`
      const span = { cols, rows }
      const icon = ResizableIcon({
        ...grid,
        span,
        item: { kind: 'icon', key: 'app', icon: { name: 'App', path: '/app' }, size },
      })
      const iconButton = Icon(icon.props).props.children.props.children[0]
      const iconLabel = iconButton.props.children.find(child =>
        child?.props?.className?.includes('icon-label ')
      )
      const folder = { kind: 'folder', id: 'folder', name: 'Folder', size, children: [] }
      const folderTile = FolderTileContents({
        ...grid,
        folder,
        span,
        metrics: visuals.getDesktopFolderTileMetrics({ ...grid, span, folderSize: size }),
      })
      const anchor = folderTile.props.children.find(child => child?.props?.titleLineCount)
      const header = anchor.type(anchor.props)
      const folderLabel = header.props.children.props.children
      const iconStyle = iconLabel.props.style
      // A tall tile's caption shares the single-cell caption line on its final row.
      const expectedTop = oneCellTop + (rows - 1) * (grid.slotHeight + grid.gridGap)
      const description = `${iconSize}, ${size}, ${titleLineCount} line mode`
      assert.equal(iconStyle.top?.get(), expectedTop, description)
      assert.equal(header.props.style.top.get(), expectedTop, description)
      assert.equal(iconStyle.y, undefined, 'caption lays out at its resting coordinate')
      assert.equal(iconLabel.type, folderLabel.type, 'both line boxes belong to spans')
      const { className, style } = folderLabel.props
      assert.ok(
        iconLabel.props.className.split(' ').every(token => className.split(' ').includes(token))
      )
      for (const property of ['lineHeight', 'height', 'display', 'WebkitLineClamp', 'whiteSpace']) {
        assert.equal(iconStyle[property], style[property], `${property}: ${description}`)
      }
    }
  }
}

function createResizeController(items, slots) {
  const state = []
  let cursor = 0
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in state)) state[index] = initial
      return [state[index], value => (state[index] = value)]
    },
    useMemo: callback => callback(),
  }
  const { useGridItemResizeController } = load('./useGridItemResizeController.ts', {
    react,
    '../model': model,
    '../domain/itemResizeTransaction': transaction,
    '../domain/dock': dock,
    '../domain/gridItems': gridItems,
    '../domain/gridGeometry': gridGeometry,
    '../domain/topLevelLayout': topLevel,
  })
  const params = {
    items,
    itemsRef: { current: items },
    outerSlotsRef: { current: slots },
    dockKeysRef: { current: [] },
    dockEnabled: true,
    columns: 4,
    pageSizeRef: { current: 16 },
    layoutDimensionsTracker: { read: () => ({ columns: 4, pageSize: 16 }) },
    setItems: value => (params.items = value),
    setOuterSlots: value => (params.outerSlotsRef.current = value),
  }
  const render = () => {
    cursor = 0
    return useGridItemResizeController(params)
  }
  return { params, render }
}

test('shared resize controller previews, cancels and repeatedly commits from the committed layout', () => {
  const { params, render } = createResizeController(
    [
      { kind: 'icon', key: 'app', icon: {} },
      { kind: 'icon', key: 'neighbor', icon: {} },
    ],
    ['app', 'neighbor', ...Array(14).fill(null)]
  )
  render().actions.preview('app', '2x2')
  assert.equal(render().renderItemById.get('app').size, '2x2')
  assert.equal(params.items[0].size, undefined)
  render().actions.cancel()
  assert.equal(render().plan, null)
  assert.equal(params.outerSlotsRef.current[1], 'neighbor')
  for (const size of ['2x2', '1x2', '2x1', '1x1']) {
    render().actions.preview('app', size)
    const preview = render()
    assert.equal(preview.renderItemById.get('app').size, size)
    preview.actions.commit('app', size)
    assert.equal(render().plan, null)
    assert.equal(params.itemsRef.current[0].size, size)
    assert.equal(render().renderItemById.get('app').size, size)
    assert.ok(params.outerSlotsRef.current.includes('neighbor'))
  }
  render().actions.preview('app', '2x2')
  params.items = [...params.items, { kind: 'icon', key: 'imported', icon: {} }]
  params.itemsRef.current = params.items
  assert.equal(render().plan, null, 'external changes invalidate the captured preview')
  render().actions.commit('app', '2x1')
  assert.ok(params.items.some(item => item.key === 'imported'))
  assert.ok(params.outerSlotsRef.current.includes('imported'), 'commit uses the latest layout')

  // Folder preview props must expose the clamped plan, not the raw diagonal gesture.
  params.items = [{ kind: 'folder', id: 'edge', name: 'Edge', size: '1x1', children: [] }]
  params.itemsRef.current = params.items
  params.outerSlotsRef.current = Array(16).fill(null)
  params.outerSlotsRef.current[3] = 'folder:edge'
  render().actions.preview('folder:edge', '2x2')
  assert.equal(render().folderResizeProps.folderResizePreview.size, '1x2')
  assert.equal(render().renderItemById.get('folder:edge').size, '1x2')
  render().actions.preview('folder:edge', '2x1')
  assert.equal(render().plan, null)
  assert.equal(render().folderResizeProps.folderResizePreview, null)
  render().actions.commit('folder:edge', '2x2')
  assert.equal(params.items[0].size, '1x2')
  assert.equal(params.outerSlotsRef.current.indexOf('folder:edge'), 3)
  render().actions.commit('folder:edge', '1x1')
  assert.equal(params.items[0].size, '1x1')
  assert.equal(params.outerSlotsRef.current.indexOf('folder:edge'), 3)
})

for (const size of ['1x2', '2x2']) {
  test(`dropped last-row folder: ${size} menu resize grows upward and moves the neighbor up one row`, () => {
    const folder = { kind: 'folder', id: 'work', name: 'Work', size: '1x1', children: [] }
    const above =
      size === '2x2'
        ? { ...folder, id: 'above', size: '2x1' }
        : { kind: 'icon', key: 'above', icon: {} }
    const sourceSlots = Array(16).fill(null)
    sourceSlots[0] = 'folder:work'
    sourceSlots[9] = model.getId(above)
    const right = { kind: 'icon', key: 'right', icon: {} }
    sourceSlots[14] = model.getId(right)
    const draggedItems = [folder, above, right]
    const drop = applyOuterDropFromSession({
      base: draggedItems,
      sourceSlots,
      session: {
        draggingId: 'folder:work',
        draggingItem: folder,
        sourceSlotIndex: 0,
        previewSlotIndex: 13,
        workingOrder: sourceSlots.map(id => (id === 'folder:work' ? null : id)),
      },
      columns: 4,
      pageSize: 16,
      resolveNearestSlotIndexByContext: () => 13,
    })
    assert.equal(drop.slots.indexOf('folder:work'), 13)
    assert.equal(drop.slots.indexOf(model.getId(above)), 9)
    const before = structuredClone(drop)
    const { params, render } = createResizeController(drop.items, drop.slots)
    render().folderResizeProps.onPreviewFolderResize('work', size)
    const preview = render()
    assert.equal(preview.folderResizeProps.folderResizePreview?.size, size)
    assert.equal(preview.plan.anchorIndex, 9)
    assert.equal(preview.plan.slots[5], model.getId(above))
    preview.folderResizeProps.onCancelFolderResize()
    assert.equal(render().plan, null)
    assert.deepEqual(
      { items: params.items, slots: params.outerSlotsRef.current },
      {
        items: before.items,
        slots: before.slots,
      }
    )

    render().folderResizeProps.onResizeFolder('work', size)
    assert.equal(render().folderResizeProps.folderResizePreview, null)
    assert.equal(render().renderItemById.get('folder:work').size, size)
    assert.deepEqual(params.outerSlotsRef.current, preview.plan.slots)
    const expected = Array(16).fill(null)
    expected[5] = model.getId(above)
    expected[9] = 'folder:work'
    expected[size === '2x2' ? 11 : 14] = 'right'
    assert.deepEqual(params.outerSlotsRef.current, expected)
    const { cells } = topLevel.buildTopLevelOccupancy(expected, params.itemsRef.current, 4, 16)
    const expectedCells = [...expected]
    expectedCells[13] = 'folder:work'
    if (size === '2x2') {
      expectedCells[10] = 'folder:work'
      expectedCells[14] = 'folder:work'
      expectedCells[6] = 'folder:above'
    }
    assert.deepEqual(cells, expectedCells)
  })
}

test('workspace icon wires size actions and renders its handle outside the activation button', () => {
  const motion = {
    motion: new Proxy({}, { get: (_, name) => name }),
    useReducedMotion: () => false,
    useTransform: (value, transform) => ({ get: () => transform(value.get()) }),
  }
  const { useIconTileMotion } = load('./useIconTileMotion.ts', {
    'framer-motion': motion,
    '../../../types': types,
    '../views/folderVisualPolicy': visuals,
    './useFolderResizeMotion': {
      useFolderResizeMotion: (metrics, _reduced, artworkSize) => {
        let value = { ...metrics, artworkSize }
        return {
          get: () => value,
          set: next => {
            value = next
          },
        }
      },
    },
  })
  const calls = [],
    store = {
      iconSize: 'medium',
      titleLineCount: 'two',
      customNames: {},
      invalidIcons: {},
      launchApp: () => calls.push('launch'),
    }
  const useIconStore = selector => selector(store)
  const actions = {
    preview: (...args) => calls.push(['preview', ...args]),
    commit: (...args) => calls.push(['commit', ...args]),
    cancel: () => calls.push('cancel'),
  }
  const { ResizableIcon } = load('../views/ResizableIcon.tsx', {
    '../../Icon': { Icon: 'Icon' },
    '../../../stores/iconStore': { useIconStore },
    '../../../types': types,
    '../views/iconTileMetrics': metrics,
    './iconTileMetrics': metrics,
    '../hooks/gridItemResizeContext': { useGridItemResizeActions: () => actions },
  })
  const { IconSelectionBadge } = load('../views/IconSelectionBadge.tsx', {
    'framer-motion': motion,
    './folderVisualPolicy': visuals,
    './iconTileMetrics': metrics,
  })
  const { Icon } = load('../../Icon.tsx', {
    react: {
      memo: component => component,
      useRef: () => ({ current: null }),
      useState: initial => [initial, () => {}],
      useEffect: () => {},
    },
    '../types': types,
    '@/lib/i18n': { translate: value => value },
    './launchpad/RunningAppIndicator': { RunningAppIndicator: 'app-indicator' },
    './launchpad/useRunningAppStates': {
      useRunningAppState: id => (id === 'running-app' ? 'foreground' : undefined),
    },
    '../stores/iconStore': { useIconStore },
    './icons/useIconRename': { useIconRename: () => ({ isRenaming: false }) },
    './icons/IconContextMenu': { IconContextMenu: 'ContextMenu' },
    './icon-grid/views/IconResizeHandle': { IconResizeHandle: 'Handle' },
    './icon-grid/views/IconSelectionBadge': { IconSelectionBadge },
    './icon-grid/domain/folderResizePolicy': resizePolicy,
    './icon-grid/hooks/useIconTileMotion': { useIconTileMotion },
    './icon-grid/views/folderVisualPolicy': visuals,
    './icon-grid/views/iconTileMetrics': metrics,
    './icon-grid/views/iconGridCaption': captions,
    './icon-grid/views/IconArtwork': load('../views/IconArtwork.tsx', {
      '../../../lib/iconPreview': iconPreview,
      '../../../lib/iconBackground': iconBackground,
      'framer-motion': motion,
      '../hooks/useRoundedIcon': { useRoundedIcon: source => (source ? 'rounded-image' : null) },
      '../hooks/useIconDominantColor': {
        useIconDominantColor: source => (source ? '#336699' : null),
      },
    }),
    'framer-motion': motion,
  })
  const { FolderTileContents } = load('../views/FolderTileContents.tsx', {
    'framer-motion': motion,
    '../../../types': types,
    '../hooks/useFolderResizeMotion': { useFolderResizeMotion: value => ({ get: () => value }) },
    './folderVisualPolicy': visuals,
    './iconGridCaption': captions,
    './FolderTilePreview': { FolderTilePreview: 'Preview' },
    './FolderResizeHandle': { FolderResizeHandle: 'Handle' },
    './FolderDropReceiver': { FolderDropReceiver: 'Receiver' },
    '../../icons/focusedItemMenuContext': { useItemMenuFocused: () => false },
  })
  for (const size of ['1x1', '1x2', '2x1', '2x2']) {
    const item = {
      kind: 'icon',
      key: 'app',
      size,
      icon: { id: 'running-app', name: 'App', path: '/app', icon_base64: 'image' },
    }
    const props = {
      item,
      span: model.getGridItemSpan(item),
      slotWidth: 76,
      slotHeight: 93,
      gridGap: 8,
      selectionMode: false,
      selected: false,
      onToggleSelect: () => {},
    }
    const entry = ResizableIcon(props)
    entry.props.gridTile.onPreview('2x2')
    entry.props.gridTile.onCommit('2x2')
    entry.props.gridTile.onCancel()
    const menu = Icon(entry.props)
    assert.equal(menu.props.resize.size, size)
    assert.equal(menu.props.resize.onResize, entry.props.gridTile.onCommit)
    const wrapper = menu.props.children
    assert.equal(wrapper.props['data-icon'], true)
    const [button, handle] = wrapper.props.children
    assert.equal(button.type, 'button')
    assert.ok(!button.props.children.some(child => child?.type === IconSelectionBadge))
    assert.equal(handle.type, 'Handle')
    assert.equal(handle.props.tile, entry.props.gridTile)
    assert.equal(button.props.style.width, entry.props.gridTile.metrics.footprintWidth)
    assert.equal(button.props.style.height, entry.props.gridTile.metrics.footprintHeight)
    const image = button.props.children.find(child =>
      child?.props?.className?.includes('icon-image')
    )
    assert.equal(image.props.style.width.get(), entry.props.gridTile.metrics.shapeWidth)
    assert.equal(image.props.style.height.get(), entry.props.gridTile.metrics.shapeHeight)
    const indicator = button.props.children.find(child => child?.type === 'app-indicator')
    assert.equal(indicator.props.layoutId, undefined)
    const imageTop = Number.parseFloat(image.props.style.translate.get().split(' ')[1])
    assert.equal(indicator.props.style.top.get(), imageTop + image.props.style.height.get())
    assert.equal(indicator.props.state, 'foreground')
    assert.equal(button.props['aria-description'], '前台运行')
    const idle = Icon({ ...entry.props, icon: { ...item.icon, id: 'idle-app' } })
    assert.ok(
      !idle.props.children.props.children[0].props.children.some(
        child => child?.type === 'app-indicator'
      )
    )
    const artwork = image.props.children.type(image.props.children.props).props.children
    assert.ok(artwork[1].props.className.includes('object-contain'))
    if (size !== '1x1') {
      const { shapeWidth, shapeHeight } = entry.props.gridTile.metrics
      const expectedSize = size === '2x2' ? shapeWidth / 2 : Math.min(shapeWidth, shapeHeight) * 0.8
      assert.equal(artwork[1].props.style.width.get(), expectedSize)
      assert.equal(artwork[1].props.style.height.get(), expectedSize)
      assert.equal(artwork[1].props.style.flexShrink, 0)
    } else assert.equal(artwork[1].props.style.width.get(), types.ICON_SIZE_CONFIG.medium.imgSize)
    if (size !== '1x1') {
      assert.equal(artwork[1].props.src, 'rounded-image')
      assert.equal(artwork[1].props.style.borderRadius, 0)
      assert.equal(artwork[1].props.style.clipPath, 'none')
      assert.equal(artwork[0].props.style.backgroundColor, '#336699')
      assert.ok(artwork[0].props.style.backgroundImage.includes('radial-gradient('))
      assert.ok(artwork[0].props.style.backgroundImage.includes('linear-gradient('))
      assert.ok(!artwork[0].props.style.backgroundImage.includes('url('))
      assert.equal(artwork[0].props.style.backgroundRepeat, 'no-repeat')
      assert.ok(image.props.className.includes(visuals.DESKTOP_TILE_SURFACE_CLASS))
      const folderMetrics = visuals.getDesktopFolderTileMetrics({
        ...props,
        folderSize: size,
        titleLineCount: store.titleLineCount,
        surfaceTitleLineCount: 'two',
      })
      assert.equal(
        image.props.style.borderRadius.get(),
        visuals.scaledRadius(folderMetrics.surfaceRadius)
      )
    } else assert.equal(artwork[0], null)
    const current = handle.props.display.get()
    handle.props.display.set({ ...current, shapeWidth: 73, shapeHeight: 91, artworkSize: 37 })
    assert.equal(image.props.style.width.get(), 73)
    assert.equal(image.props.style.height.get(), 91)
    assert.equal(artwork[1].props.style.width.get(), 37)
    assert.equal(
      artwork[1].props.style.transition,
      'none',
      'no second CSS transition behind the frame'
    )
    assert.equal(ResizableIcon({ ...props, interactive: false }).props.gridTile.onCommit, undefined)
    assert.equal(
      Icon(ResizableIcon({ ...props, interactive: false }).props).props.resize,
      undefined
    )
  }
  assert.deepEqual(calls.slice(0, 3), [
    ['preview', 'app', '2x2'],
    ['commit', 'app', '2x2'],
    'cancel',
  ])
  const sharedIcon = Icon({
    artworkLayoutId: 'folder-child-app',
    icon: { id: 'running-app', name: 'App', path: '/app', icon_base64: 'image' },
    selectionKey: 'app',
    selectionMode: true,
    selected: true,
    onToggleSelect() {},
  })
  const sharedImage = sharedIcon.props.children.props.children[0].props.children.find(child =>
    child?.props?.className?.includes('icon-image')
  )
  assert.equal(
    sharedImage.props.layoutId,
    undefined,
    'the image box must not own a second projection'
  )
  const sharedArtwork = sharedImage.props.children.type(sharedImage.props.children.props).props
    .children[1]
  assert.equal(sharedArtwork.props.layoutId, 'folder-child-app')
  const sharedButton = sharedIcon.props.children.props.children[0]
  assert.equal(sharedButton.props['aria-pressed'], true)
  const badge = sharedButton.props.children.find(child => child?.type === IconSelectionBadge)
  const sharedBadge = badge.type(badge.props)
  assert.equal(sharedBadge.props['data-icon-selection-badge'], true)
  assert.equal(
    sharedBadge.props.layoutId,
    visuals.getFolderChildSelectionLayoutId(sharedArtwork.props.layoutId)
  )
  assert.equal(sharedBadge.props.layoutCrossfade, true)
  assert.equal(sharedBadge.props.transition, sharedArtwork.props.transition)
  assert.ok(sharedBadge.props.children)
  const sharedMark = sharedIcon.props.children.props.children[0].props.children.find(
    child => child?.type === 'app-indicator'
  )
  assert.equal(
    sharedMark.props.layoutId,
    visuals.getFolderChildIndicatorLayoutId(sharedArtwork.props.layoutId)
  )
  assert.equal(sharedMark.props.transition, sharedArtwork.props.transition)
  assert.equal(
    sharedMark.props.style.top,
    types.ICON_GRID_TILE_PADDING_Y + types.ICON_SIZE_CONFIG.medium.imgSize
  )
  assert.equal(sharedArtwork.props.layoutCrossfade, false)
  assert.equal(
    sharedArtwork.props.src,
    'image',
    'folder flights keep the original bitmap, as drag previews do'
  )
  assert.doesNotMatch(sharedImage.props.className, /flex-1|transition-all/)
  assert.match(sharedImage.props.className, /shrink-0 grow-0/)
  assert.match(sharedImage.props.className, /overflow-visible/)
  assert.doesNotMatch(sharedImage.props.className, /overflow-hidden/)
  assert.equal(sharedImage.props.style.height, types.ICON_SIZE_CONFIG.medium.imgSize)
  const sharedLabel = sharedIcon.props.children.props.children[0].props.children.find(child =>
    child?.props?.className?.startsWith('icon-label ')
  )
  assert.equal(sharedLabel.props.layoutId, visuals.getFolderChildLabelLayoutId('folder-child-app'))
  assert.equal(sharedLabel.props.layoutCrossfade, true)
  assert.equal(sharedLabel.props.transition, visuals.FOLDER_SHARED_LAYOUT_TRANSITION)
  for (const state of ['initial', 'animate', 'exit']) {
    assert.equal(
      sharedLabel.props[state],
      undefined,
      'the shared flight owns both movement and opacity'
    )
  }
  for (const iconSize of ['small', 'medium', 'large']) {
    store.iconSize = iconSize
    for (const titleLineCount of ['one', 'two']) {
      store.titleLineCount = titleLineCount
      assertWorkspaceCaptionAlignment({ Icon, ResizableIcon, FolderTileContents }, store)
    }
  }
  store.iconSize = 'medium'
  store.titleLineCount = 'two'
  const fallback = Icon({
    artworkLayoutId: 'fallback',
    icon: { name: 'Fallback', path: '/fallback' },
    selectionKey: 'fallback',
    selectionMode: false,
    selected: false,
    onToggleSelect() {},
  })
  const fallbackBox = fallback.props.children.props.children[0].props.children.find(child =>
    child?.props?.className?.includes('icon-image')
  )
  const fallbackArtwork = fallbackBox.props.children.type(fallbackBox.props.children.props).props
    .children[1]
  assert.equal(fallbackArtwork.props.layoutId, 'fallback')
  assert.equal(
    fallbackArtwork.props.style.width,
    32,
    'project the glyph rather than its 48px container'
  )
})

test('only a focused resize handle prepares icon assets, and it reuses the surface animation', () => {
  let focused = false
  const effects = [],
    prepared = []
  const display = { get: () => ({ shapeWidth: 48, shapeHeight: 48 }) }
  const { IconResizeHandle } = load('../views/IconResizeHandle.tsx', {
    react: { useEffect: callback => effects.push(callback) },
    '../../icons/focusedItemMenuContext': { useItemMenuFocused: () => focused },
    '../hooks/useDocumentDirection': { useDocumentDirection: () => 'ltr' },
    '../../../lib/iconPreview': iconPreview,
    '../../../lib/iconColorSampling': { loadIconColor: source => prepared.push(['color', source]) },
    '../services/roundedIcon': { loadRoundedIcon: source => prepared.push(['rounded', source]) },
    './FolderResizeHandle': { FolderResizeHandle: 'FolderResizeHandle' },
  })
  const props = {
    source: 'data:image/png;base64,icon',
    display,
    tile: {
      span: { cols: 1, rows: 1 },
      slotWidth: 96,
      slotHeight: 110,
      gridGap: 8,
      onPreview() {},
      onCommit() {},
      onCancel() {},
    },
  }
  assert.equal(IconResizeHandle(props).props.display, display)
  effects.splice(0).forEach(callback => callback())
  assert.equal(prepared.length, 0)
  focused = true
  assert.equal(IconResizeHandle(props).props.display, display)
  effects.splice(0).forEach(callback => callback())
  assert.deepEqual(prepared, [
    ['color', props.source],
    ['rounded', props.source],
  ])
})

for (const [hook, service, read, loadValue] of [
  [
    'useIconDominantColor',
    '../../../lib/iconColorSampling',
    'readCachedIconColor',
    'loadIconColor',
  ],
  ['useRoundedIcon', '../services/roundedIcon', 'readCachedRoundedIcon', 'loadRoundedIcon'],
]) {
  test(`${hook} discards stale results and retains cached results in drag clones`, async () => {
    let state,
      effect,
      writes = 0
    const pending = new Map(),
      cache = new Map([['cached', '#336699']])
    const { [hook]: useValue } = load(`./${hook}.ts`, {
      react: {
        useState: initial => {
          state ??= initial()
          return [
            state,
            next => {
              state = next
              writes += 1
            },
          ]
        },
        useEffect: callback => {
          effect = callback
        },
      },
      [service]: {
        [read]: source => cache.get(source) ?? null,
        [loadValue]: source => new Promise(resolve => pending.set(source, resolve)),
      },
    })
    assert.equal(useValue('cached'), '#336699')
    const cleanupCached = effect()
    cleanupCached()
    assert.equal(useValue('new'), null)
    const cleanupNew = effect()
    pending.get('cached')('#ff0000')
    await Promise.resolve()
    assert.equal(writes, 0)
    pending.get('new')('#00ff00')
    await Promise.resolve()
    assert.equal(useValue('new'), '#00ff00')
    cleanupNew()
    assert.equal(useValue(undefined), null)
    assert.equal(effect(), undefined)
    assert.equal(pending.size, 2, 'compact icons request no color decoding')
  })
}
