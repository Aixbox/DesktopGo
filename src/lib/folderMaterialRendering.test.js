import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import {
  FOLDER_MODAL_MATERIAL_CLASS,
  FOLDER_MODAL_SHELL_CLASS,
} from '../components/icon-grid/views/folderVisualPolicy.ts'

const material = postcss.parse(
  readFileSync(new URL('../styles/folder-material.css', import.meta.url), 'utf8')
)
const globals = postcss.parse(
  readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8')
)
const surfaceSelector =
  "[data-folder-material='coloros'] :is(.folder-icon-surface, .launchpad-material-surface)"
const glassSearchSelector = "[data-folder-material='glass'] .launchpad-search-bar"
const glassSidebarSelector = "[data-folder-material='glass'] .scroll-grid-sidebar"
const glassFolderSelector = "[data-folder-material='glass'] [data-folder-tile-material]"
const drawerMaterialSelector =
  "[data-folder-material='glass'] .launchpad-folder-panel .launchpad-material-surface"
const surface = material.nodes.find(node => node.selector === surfaceSelector)
const declaration = (rule, property) => rule?.nodes.find(node => node.prop === property)

test('folders, Dock and search opt into native live blur with no precomputed texture', () => {
  assert.ok(surface)
  assert.match(declaration(surface, 'filter')?.value ?? '', /^brightness\(\d+(?:\.\d+)?\)$/)
  assert.equal(declaration(surface, 'background-color')?.value, 'var(--coloros-folder-fill)')
  assert.equal(declaration(surface, 'background-image')?.value, 'none')
  assert.equal(declaration(surface, 'border-color')?.value, 'transparent')
  assert.equal(declaration(surface, 'box-shadow')?.value, 'none')
  // Blur strength is a visual tuning value, not a fixed behavioral contract.
  const backdrop = declaration(surface, 'backdrop-filter')?.value ?? ''
  const blur = backdrop.match(/(?:^|\s)blur\((\d+(?:\.\d+)?)px\)(?=\s|$)/)
  assert.ok(blur && Number(blur[1]) > 0, 'frost must retain a positive live backdrop blur')
  assert.equal(declaration(surface, '-webkit-backdrop-filter')?.value, backdrop)
  for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
    assert.equal(declaration(surface, property)?.important, true)
  }
  material.walkDecls(decl => {
    assert.doesNotMatch(decl.value, /--folder-material-texture|url\(/)
    assert.notEqual(decl.prop, 'opacity', 'background alpha must not fade the entire control')
    assert.ok(
      !['border-radius', 'corner-shape'].includes(decl.prop),
      'component geometry stays intact'
    )
  })
})

test('the material opt-in outranks the launchpad compatibility reset without enabling other panels', () => {
  // Both rules are unlayered and important. The scoped surface selector has two
  // class/attribute components; each blanket descendant selector only has one.
  assert.equal(surface.parent.type, 'root')
  for (const name of ['launchpad-bg', 'launchpad-scroll-layout']) {
    const reset = globals.nodes.find(node => {
      if (!node.selector) return false
      const selectors = postcss.list.comma(node.selector)
      return selectors.length === 2 && selectors[0] === `.${name}` && selectors[1] === `.${name} *`
    })
    assert.ok(reset, `${name} keeps its scoped compatibility rule`)
    assert.equal(reset.parent.type, 'root')
    for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
      assert.equal(declaration(reset, property)?.value, 'none')
      assert.equal(declaration(reset, property)?.important, true)
      assert.equal(declaration(surface, property)?.important, true)
    }
  }
  const optIns = []
  material.walkDecls('backdrop-filter', decl => {
    if (decl.value !== 'none') optIns.push(...decl.parent.selectors)
  })
  assert.deepEqual(optIns, [
    surfaceSelector,
    glassFolderSelector,
    drawerMaterialSelector,
    glassSearchSelector,
    glassSidebarSelector,
  ])
})

test('the shared drawer and folder layer fills the entire shell with the original theme tint', () => {
  for (const classes of [FOLDER_MODAL_SHELL_CLASS, FOLDER_MODAL_MATERIAL_CLASS]) {
    assert.match(classes, /absolute inset-0/)
    assert.match(classes, /rounded-\[inherit\]/)
  }
  assert.match(FOLDER_MODAL_SHELL_CLASS, /pointer-events-none/)
  assert.match(FOLDER_MODAL_SHELL_CLASS, /overflow-hidden/)
  assert.match(
    FOLDER_MODAL_MATERIAL_CLASS,
    /launchpad-glass-panel-strong launchpad-material-surface/
  )
  const panel = globals.nodes.find(node => node.selector === '.launchpad-glass-panel-strong')
  assert.equal(
    declaration(panel, 'background').value,
    'color-mix(in oklch, var(--background) 86%, transparent)'
  )
  for (const property of ['border', 'box-shadow', 'backdrop-filter']) {
    assert.ok(declaration(panel, property))
  }
  assert.equal(declaration(panel, 'filter'), undefined)
  assert.equal(declaration(panel, 'opacity'), undefined)
  assert.equal(declaration(surface, 'background-color').value, 'var(--coloros-folder-fill)')
  assert.equal(declaration(surface, 'filter').value, 'brightness(1.2)')
  assert.equal(declaration(surface, 'backdrop-filter').value, 'blur(20px)')
  for (const [selector, tint] of [
    ["[data-folder-material='coloros']", 'rgb(255 255 255 / 30%)'],
    [":root.dark[data-folder-material='coloros']", 'rgb(16 16 16 / 50%)'],
  ]) {
    const theme = material.nodes.find(rule => rule.selector === selector)
    assert.equal(declaration(theme, '--coloros-folder-fill').value, tint)
  }
})

test('glass folder material restores blur below the launchpad compatibility reset', () => {
  const glassPanel = material.nodes.find(
    node =>
      node.selector ===
      "[data-folder-material='glass'] .launchpad-folder-panel .launchpad-material-surface"
  )
  assert.ok(glassPanel)
  for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
    assert.equal(declaration(glassPanel, property)?.value, 'blur(18px) saturate(142%)')
    assert.equal(declaration(glassPanel, property)?.important, true)
  }
})

test('default folder glass uses the same blur utility on the tile and its return surface', () => {
  const glass = material.nodes.find(node => node.selector === glassFolderSelector)
  for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
    const blur = declaration(glass, property)
    assert.equal(blur.important, true)
    assert.equal(blur.value, 'var(--tw-backdrop-blur, blur(16px))')
  }
  const fallback = globals.nodes.find(
    node =>
      node.selector ===
      '.folder-return-material:has(> [data-folder-tile-material]) > .launchpad-material-surface'
  )
  assert.equal(declaration(fallback, 'display').value, 'none')
})

test('default search and sidebar glass restore the shared panel blur on their outer surfaces', () => {
  const search = material.nodes.find(node => node.selector === glassSearchSelector)
  const glass = material.nodes.find(node => node.selectors?.includes(glassSidebarSelector))
  assert.ok(glass.selectors.includes(glassSearchSelector))
  const panel = globals.nodes.find(node => node.selector === '.launchpad-glass-panel')
  assert.match(declaration(search, 'background-color').value, /transparent/)
  assert.match(declaration(panel, 'background').value, /var\(--background\).*transparent/)
  for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
    const blur = declaration(glass, property)
    assert.match(blur.value, /blur\([1-9]\d*px\)/)
    assert.equal(blur.value, declaration(panel, property).value)
    assert.equal(blur.important, true)
  }
})

test('the sidebar keeps one theme-aware panel and a legible selection over the wallpaper', () => {
  const sidebarTint = material.nodes.find(node => node.selector === glassSidebarSelector)
  assert.match(declaration(sidebarTint, 'background-color').value, /transparent/)
  for (const stylesheet of [globals, material]) {
    stylesheet.walkRules(rule => {
      if (!/\.scroll-grid-group-(active|surface)\b/.test(rule.selector)) return
      for (const property of [
        'background',
        'background-color',
        'border',
        'border-color',
        'box-shadow',
      ]) {
        assert.equal(declaration(rule, property)?.value, undefined, rule.selector)
      }
    })
  }
  globals.walkRules(rule => {
    if (!rule.selectors.some(selector => selector.endsWith('.scroll-grid-sidebar'))) return
    assert.equal(declaration(rule, 'background'), undefined, 'avoid overriding the shared tint')
  })
  for (const [prefix, theme] of [
    ['', 'light'],
    ['.dark ', 'dark'],
  ]) {
    const active = globals.nodes.find(
      node => node.selector === prefix + '.scroll-grid-group-active'
    )
    assert.ok(declaration(active, 'color').value.includes('--accent-selected-foreground-' + theme))
    const icon = globals.nodes.find(
      node => node.selector === prefix + '.scroll-grid-custom-group-icon'
    )
    assert.match(declaration(icon, 'background').value, /var\(--primary\) [1-9]\d?%, transparent/)
  }
  const fallback = material.nodes.find(
    node => node.name === 'supports' && node.params.startsWith('not ')
  )
  const sidebar = fallback.nodes.find(
    node => node.selector === '[data-folder-material] .scroll-grid-sidebar'
  )
  assert.equal(declaration(sidebar, 'background').value, 'var(--background)')
})

test('sidebar hover uses a lighter tint of each Dock material without adding blur', () => {
  for (const [prefix, tint] of [
    ['', 'color-mix(in srgb, var(--background) 23%, transparent)'],
    ['.dark ', 'rgb(0 0 0 / 12%)'],
    [
      "[data-folder-material='coloros'] ",
      'color-mix(in srgb, var(--coloros-folder-fill) 50%, transparent)',
    ],
  ]) {
    const row = globals.nodes.find(node => node.selector === prefix + '.scroll-grid-group-item')
    assert.equal(declaration(row, '--scroll-grid-group-hover')?.value, tint)
    assert.equal(declaration(row, 'backdrop-filter'), undefined)
  }
})

test('standard backdrop declarations follow their prefixed fallback for production CSS', () => {
  material.walkDecls('-webkit-backdrop-filter', prefixed => {
    const standard = prefixed.next()
    assert.equal(standard?.prop, 'backdrop-filter')
    assert.equal(standard.value, prefixed.value)
    assert.equal(standard.important, prefixed.important)
  })
})

test('both themes keep translucent tint colors while allowing visual tuning', () => {
  for (const selector of [
    "[data-folder-material='coloros']",
    ":root.dark[data-folder-material='coloros']",
  ]) {
    const rule = material.nodes.find(node => node.selector === selector)
    const fill = declaration(rule, '--coloros-folder-fill')?.value ?? ''
    const rgba = fill.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*(\d+(?:\.\d+)?)%\s*\)$/)
    assert.ok(rgba, `${selector} must define an RGB tint with explicit alpha`)
    assert.ok(rgba.slice(1, 4).every(channel => Number(channel) <= 255))
    assert.ok(
      Number(rgba[4]) > 0 && Number(rgba[4]) < 100,
      'tint must let the blurred backdrop show through'
    )
  }
})

for (const condition of ['(prefers-reduced-transparency: reduce)', '(forced-colors: active)']) {
  test(`${condition} turns off both blur and brightness and uses an opaque background`, () => {
    const media = material.nodes.find(node => node.type === 'atrule' && node.params === condition)
    const accessible = media.nodes.find(node => node.selectors?.includes(surfaceSelector))
    assert.ok(accessible.selectors.includes(glassSearchSelector))
    assert.ok(accessible.selectors.includes(glassSidebarSelector))
    assert.ok(accessible.selectors.includes(glassFolderSelector))
    assert.ok(accessible.selectors.includes(drawerMaterialSelector))
    assert.equal(declaration(accessible, 'background')?.important, true)
    assert.equal(declaration(accessible, 'filter')?.value, 'none')
    for (const property of ['backdrop-filter', '-webkit-backdrop-filter']) {
      assert.equal(declaration(accessible, property)?.value, 'none')
      assert.equal(declaration(accessible, property)?.important, true)
    }
    assert.equal(
      declaration(accessible, 'background')?.value,
      condition === '(forced-colors: active)'
        ? 'Canvas'
        : 'color-mix(in srgb, var(--background) 88%, var(--foreground) 12%)'
    )
  })
}

test('search focus and filter-button states remain available with the new surface', () => {
  const focus = material.nodes.find(
    node => node.selector === '.launchpad-search-bar:has(.launchpad-search-input:focus-visible)'
  )
  assert.equal(declaration(focus, 'outline')?.value, '2px solid var(--ring)')
  assert.equal(declaration(focus, 'outline-offset')?.value, '0')
  const filter = material.nodes.find(node => node.selector === '.launchpad-search-filter')
  assert.equal(declaration(filter, 'text-shadow')?.value, 'none')
  assert.equal(declaration(filter, 'backdrop-filter'), undefined)
})

test('AI preview honors wallpaper foreground and avoids applying brightness to its text', () => {
  const selector = "[data-launchpad-background='custom'] .ai-layout-preview-bar"
  const bar = material.nodes.find(node => node.selector === selector)
  assert.equal(declaration(bar, 'color').value, 'var(--launchpad-label-color, var(--foreground))')
  assert.equal(declaration(bar, 'filter').value, 'none')
  for (const media of material.nodes.filter(node => node.name === 'media')) {
    const fallback = media.nodes.find(rule => rule.selectors?.includes(selector))
    assert.equal(declaration(fallback, 'text-shadow').value, 'none')
    assert.match(declaration(fallback, 'color').value, /^(CanvasText|var\(--foreground\))$/)
  }
})

test('folder hover, drag and landing wrappers keep live backdrop sampling available', () => {
  const wrapperSelectors = [
    "[data-folder-material='glass'] .folder-tile-body",
    "[data-folder-material='glass'] .launchpad-dock-motion:has([data-folder-tile-material])",
    "[data-folder-material='coloros'] .folder-tile-body",
    "[data-folder-material='coloros'] [data-dock-panel]",
    "[data-folder-material='coloros'] .scroll-grid-sidebar",
    "[data-folder-material='coloros'] .launchpad-dock-motion:has([data-item-focus-visual])",
    "[data-folder-material='coloros'] .launchpad-drag-ghost:has(.folder-icon-surface)",
    "[data-folder-material='coloros'] .launchpad-drop-flight:has(.folder-icon-surface)",
  ]
  for (const selector of wrapperSelectors) {
    const override = material.nodes.find(
      node =>
        node.selector &&
        postcss.list
          .comma(node.selector)
          .map(value => value.replace(/\s+/g, ' '))
          .includes(selector)
    )
    assert.ok(override, `${selector} must keep its descendants' backdrop accessible`)
    assert.equal(declaration(override, 'filter')?.value, 'none')
    assert.equal(declaration(override, 'filter')?.important, true)
    assert.equal(
      declaration(override, 'transform'),
      undefined,
      'Dock lift and press movement stay intact'
    )
    assert.equal(declaration(override, 'opacity'), undefined)
  }
  for (const selector of [
    '.folder-tile-body:hover',
    '.folder-tile-body:active',
    '.launchpad-dock-motion:hover',
    '.launchpad-dock-motion:active',
    '.launchpad-drag-ghost',
    '.launchpad-drop-flight',
  ]) {
    const rule = globals.nodes.find(node => node.selector === selector)
    const filter = declaration(rule, 'filter')
    assert.ok(
      filter && filter.value !== 'none',
      'other materials keep their original interaction effects'
    )
    assert.ok(!filter.important, 'the frost wrapper override must win for hover and press')
  }
})

test('projected folder surfaces never lag behind Motion through a CSS geometry transition', () => {
  for (const selector of ["[data-folder-material='coloros'] [data-folder-tile-material]"]) {
    const rule = material.nodes.find(
      node => node.selector && postcss.list.comma(node.selector).includes(selector)
    )
    assert.ok(rule)
    const properties = postcss.list.comma(declaration(rule, 'transition-property').value)
    assert.deepEqual(properties, ['background-color', 'border-color', 'box-shadow'])
    assert.equal(declaration(rule, 'backdrop-filter'), undefined)
  }
  const modalSurfaceSelector =
    "[data-folder-material='coloros'] .launchpad-folder-panel .launchpad-material-surface"
  const modalSurface = material.nodes.find(node => node.selector === modalSurfaceSelector)
  assert.ok(modalSurface)
  assert.deepEqual(postcss.list.comma(declaration(modalSurface, 'transition-property').value), [
    'background-color',
    'border-color',
    'box-shadow',
  ])
})

test('folder entry keeps moving artwork visible without changing the reserved grid width', () => {
  const moving = globals.nodes.find(
    node =>
      node.selector ===
      ".launchpad-folder-panel:not([data-folder-motion='open']) .folder-modal-scroll"
  )
  assert.equal(
    declaration(moving, 'overflow')?.value,
    'visible',
    'the shared artwork must not be clipped during its flight'
  )
  const movingViewport = globals.nodes.find(
    node =>
      node.selector ===
      ".launchpad-folder-panel:not([data-folder-motion='open']) .folder-modal-viewport-scrollable"
  )
  assert.equal(declaration(movingViewport, 'width')?.value, 'calc(100% + 200vw)')
  assert.equal(declaration(movingViewport, 'margin-left')?.value, '-100vw')
  assert.equal(declaration(movingViewport, 'padding-inline')?.value, '100vw')
  const staticViewport = globals.nodes.find(
    node => node.selector === '.folder-modal-viewport-scrollable'
  )
  assert.equal(declaration(staticViewport, 'overflow')?.value, 'hidden')
  assert.equal(
    globals.nodes.some(
      node =>
        node.selector?.replace(/\s+/g, ' ').trim() ===
        ".launchpad-folder-panel:not([data-folder-motion='open']) .folder-modal-scroll[data-folder-scrollable='true']"
    ),
    false,
    'long folders must not add a horizontal clip during the shared flight'
  )
  const thumb = globals.nodes.find(
    node => node.selector === '.folder-modal-scroll::-webkit-scrollbar-thumb'
  )
  assert.equal(declaration(thumb, 'transition')?.value, 'background-color 180ms ease')
  const hiddenThumb = globals.nodes.find(
    node =>
      node.selector?.replace(/\s+/g, ' ').trim() ===
      ".launchpad-folder-panel[data-folder-motion='opening'] .folder-modal-scroll::-webkit-scrollbar-thumb, .launchpad-folder-panel[data-folder-motion='closing'] .folder-modal-scroll::-webkit-scrollbar-thumb"
  )
  assert.equal(declaration(hiddenThumb, 'background-color')?.value, 'transparent')
  const settledPanel = globals.nodes.find(
    node => node.selector === ".launchpad-folder-panel[data-folder-motion='open']"
  )
  assert.equal(
    declaration(settledPanel, 'overflow')?.value,
    'hidden',
    'the settled panel must clip long folder content at its final bounds'
  )
  assert.equal(
    declaration(moving, 'padding-right')?.value,
    undefined,
    'the flight must keep the final content gutter unchanged'
  )
  const viewport = globals.nodes.find(node => node.selector === '.folder-modal-scroll')
  assert.equal(declaration(viewport, 'scrollbar-gutter')?.value, 'stable')
  assert.equal(
    declaration(viewport, 'scrollbar-color')?.value,
    'var(--native-scrollbar-thumb-rest) transparent'
  )
  const track = globals.nodes.find(
    node => node.selector === '.folder-modal-scroll::-webkit-scrollbar-track'
  )
  assert.equal(declaration(track, 'background')?.value, 'transparent')
  assert.equal(
    declaration(viewport, 'padding-right')?.value,
    'max(0px, calc(20px - var(--native-scrollbar-rail-size)))'
  )
})

test('folder opening keeps its target corner radius resolvable by Motion projection', () => {
  const source = readFileSync(
    new URL('../components/icon-grid/views/FolderModalView.tsx', import.meta.url),
    'utf8'
  )
  const radius = source.match(/borderRadius:\s*([\s\S]*?),\s*\n\s*}\}\s*\n\s*onPointerDown/)
  assert.ok(radius)
  assert.match(radius[1], /parseFloat\(\s*getComputedStyle\(document\.documentElement\)/)
  assert.doesNotMatch(radius[1], /^scaledRadius\(/)
  assert.match(
    source,
    /data-folder-motion=\{!isPresent \? 'closing' : settled \|\| reducedMotion \? 'open' : 'opening'\}/
  )
})

test('CSS never delays or hides moving captions based on the panel phase', () => {
  globals.walkRules(rule => {
    if (!rule.selector.includes('launchpad-folder-panel') || !rule.selector.includes('icon-label'))
      return
    for (const property of ['opacity', 'visibility', 'transition', 'animation']) {
      assert.equal(
        declaration(rule, property),
        undefined,
        `${property} must stay with shared layout`
      )
    }
  })
})
