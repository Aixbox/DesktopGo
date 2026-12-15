;(() => {
  const $ = selector => document.querySelector(selector)
  const stage = $('#demo')
  const launcher = $('.launcher')
  const grid = $('#tiles')
  const paging = $('.paging')
  const query = $('#query')
  const results = $('#results')
  const notice = $('.launch-status')
  const restore = $('#restore')
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const local = (zh, en) => (document.documentElement.lang === 'en' ? en : zh)

  // App artwork: SVG Logos (CC0), https://github.com/gilbarbara/logos via @iconify-json/logos.
  // Stable IDs let an icon travel between a tile and a folder without launching any software.
  const apps = [
    ['chrome', 'Chrome', ''],
    ['visual-studio-code', 'VS Code', 'light'],
    ['figma', 'Figma', 'dark'],
    ['notion-icon', 'Notion', 'light'],
    ['adobe-photoshop', 'Photoshop', ''],
    ['spotify-icon', 'Spotify', 'green'],
    ['telegram', 'Telegram', ''],
    ['steam', 'Steam', 'round'],
    ['microsoft-edge', 'Edge', ''],
    ['obsidian-icon', 'Obsidian', 'dark'],
    ['discord-icon', 'Discord', 'blue'],
    ['blender', 'Blender', 'light'],
    ['github-icon', 'GitHub', 'round'],
    ['slack-icon', 'Slack', 'light'],
    ['postman-icon', 'Postman', ''],
    ['zoom-icon', 'Zoom', ''],
    ['adobe-illustrator', 'Illustrator', ''],
    ['adobe-premiere', 'Premiere Pro', ''],
    ['docker-icon', 'Docker', 'light'],
    ['firefox', 'Firefox', ''],
    ['git-icon', 'Git', 'light'],
    ['google-drive-2020', 'Drive', 'light'],
    ['google-gmail-2020', 'Gmail', 'light'],
    ['microsoft-onedrive', 'OneDrive', 'light'],
    ['todoist-icon', 'Todoist', ''],
    ['whatsapp-icon', 'WhatsApp', ''],
    ['youtube-icon', 'YouTube', 'light'],
    ['sublimetext-icon', 'Sublime Text', 'dark'],
    ['dropbox', 'Dropbox', 'light'],
    ['webstorm', 'WebStorm', ''],
    ['intellij-idea', 'IntelliJ IDEA', ''],
    ['adobe-lightroom', 'Lightroom', ''],
  ].map(([id, name, style]) => ({ id, name, style }))
  const groups = [
    ['网页浏览', 'Web', [0, 8, 19, 22]],
    ['创意设计', 'Design', [2, 4, 11, 16]],
    ['开发工具', 'Dev tools', [1, 12, 18, 20]],
    ['笔记效率', 'Productivity', [3, 9, 24, 27]],
    ['沟通协作', 'Chat', [6, 10, 13, 25]],
    ['影音娱乐', 'Media', [5, 7, 17, 26]],
    ['云端办公', 'Cloud', [21, 23, 28, 15]],
    ['创作工具', 'Studio', [14, 29, 30, 31]],
  ].map(([zh, en, ids]) => ({ zh, en, apps: ids.map(i => apps[i]) }))
  const order = [...apps]
  let grouped = false
  let folder = null
  let page = 0
  let chosen = 0
  let columns, rows
  let dismiss

  function button(label, action) {
    const element = document.createElement('button')
    element.title = label
    element.setAttribute('aria-label', label)
    element.onclick = action
    return element
  }

  function icon(app) {
    const wrapper = document.createElement('span')
    wrapper.className = `app-icon ${app.style}`
    wrapper.dataset.app = app.id
    const image = new Image()
    image.alt = ''
    image.src = `assets/apps/${app.id}.svg`
    wrapper.append(image)
    return wrapper
  }

  function preview(item) {
    clearTimeout(dismiss)
    let image
    if (item.file) {
      image = new Image()
      image.alt = ''
      image.className = 'preview'
      image.src = `assets/images/${item.file}.webp`
    } else {
      image = icon(item)
    }
    const caption = item.file
      ? item.name
      : local(`模拟启动 ${item.name}`, `Launch preview: ${item.name}`)
    notice.replaceChildren(image, caption)
    dismiss = setTimeout(() => notice.replaceChildren(), item.file ? 2300 : 1200)
  }

  function tile(item) {
    const isFolder = Boolean(item.apps)
    const name = isFolder ? local(item.zh, item.en) : item.name
    const element = button(name, () => {
      if (!isFolder) return preview(item)
      folder = item
      renderGrid()
      grid.firstElementChild.focus({ preventScroll: true })
    })
    element.className = 'tile'
    if (isFolder) {
      element.classList.add('folder')
      const bundle = document.createElement('span')
      bundle.className = 'bundle'
      bundle.append(...item.apps.map(icon))
      element.append(bundle)
    } else {
      element.append(icon(item))
      if (!grouped) {
        element.classList.add('sortable')
        element.setAttribute(
          'aria-keyshortcuts',
          'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown'
        )
        element.title = `${name} · ${local('拖动或用 Alt + 方向键排序', 'Drag or use Alt + arrows to move')}`
      }
    }
    const caption = document.createElement('span')
    caption.textContent = name
    element.append(caption)
    return element
  }

  function positions() {
    const rects = new Map()
    if (!reduce.matches) {
      grid
        .querySelectorAll('[data-app]')
        .forEach(el => rects.set(el.dataset.app, el.getBoundingClientRect()))
    }
    return rects
  }

  function animateGrid(previous, first) {
    if (reduce.matches) return
    const easing = 'cubic-bezier(.2,.85,.25,1)'
    grid.querySelectorAll('[data-app]').forEach((el, i) => {
      const from = previous.get(el.dataset.app)
      if (!from) return
      const to = el.getBoundingClientRect()
      if (!to.width) return
      const x = from.x - to.x + (from.width - to.width) / 2
      const y = from.y - to.y + (from.height - to.height) / 2
      el.animate(
        [
          { transform: `translate(${x}px,${y}px) scale(${from.width / to.width})` },
          { transform: 'none' },
        ],
        { duration: 510, easing, delay: i * 7, fill: 'backwards' }
      )
    })
    if (!previous.size || !grouped) {
      Array.from(grid.children).forEach((el, i) => {
        if (previous.has(el.firstElementChild.dataset.app)) return
        el.animate(
          [
            { opacity: 0, transform: 'translateY(12px) scale(.8)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 450, easing, delay: (first ? 440 : 0) + i * 22, fill: 'backwards' }
        )
      })
    }
  }

  function renderGrid(first = false) {
    const previous = positions()
    const capacity = rows * columns
    const list = folder?.apps ?? (grouped ? groups : order)
    const pages = Math.ceil(list.length / capacity)
    page = Math.min(page, pages - 1)
    grid.replaceChildren(...list.slice(page * capacity, (page + 1) * capacity).map(tile))
    grid.classList.toggle('compact', Boolean(folder) || grouped)
    paging.replaceChildren()
    if (pages > 1) {
      for (let i = 0; i < pages; i++) {
        const dot = button(local(`第 ${i + 1} 页`, `Page ${i + 1}`), () => {
          page = i
          renderGrid()
          paging.children[i].focus({ preventScroll: true })
        })
        if (i === page) dot.setAttribute('aria-current', 'page')
        paging.append(dot)
      }
    } else {
      const back = button(
        folder ? local('返回分组', 'Back to groups') : local('退出分组预览', 'Leave preview'),
        () => {
          showApps(Boolean(folder))
          grid.firstElementChild.focus({ preventScroll: true })
        }
      )
      back.textContent = back.title
      back.className = 'back'
      paging.append(back)
    }
    animateGrid(previous, first)
  }

  function search() {
    const term = query.value.trim().toLowerCase()
    results.hidden = !term
    grid.hidden = paging.hidden = Boolean(term)
    if (!term) return
    const files = [
      { file: 'day', name: 'DesktopGo.webp', keywords: '晴空海岸' },
      { file: 'sunset', name: 'Sunset.webp', keywords: '海边日落' },
      { file: 'night', name: 'Night.webp', keywords: '海岸星夜' },
    ]
    const matches = [...apps, ...files].filter(
      item =>
        item.name.toLowerCase().includes(term) ||
        item.file?.includes(term) ||
        item.keywords?.includes(term)
    )
    results.replaceChildren()
    results.scrollTop = 0
    chosen = 0
    if (!matches.length) {
      const empty = document.createElement('p')
      empty.textContent = local(
        '没有匹配的示例。试试 Chrome 或 .webp',
        'No matches. Try Chrome or .webp'
      )
      results.append(empty)
      return
    }
    for (const item of matches) {
      const match = button(item.name, () => preview(item))
      match.append(item.file ? $('#wallpaper svg').cloneNode(true) : icon(item), item.name)
      const type = document.createElement('small')
      type.textContent = item.file ? local('图片', 'Image') : local('应用', 'App')
      match.append(type)
      results.append(match)
    }
    results.firstElementChild.classList.add('selected')
  }

  function showApps(previewGroups) {
    query.value = ''
    search()
    grouped = previewGroups
    page = 0
    folder = null
    $('#group').setAttribute('aria-pressed', grouped)
    $('#apps').setAttribute('aria-pressed', !grouped)
    renderGrid()
  }

  function toggleLauncher() {
    const hide = !launcher.inert
    launcher.inert = hide
    restore.hidden = !hide
    ;(hide ? restore : query).focus({ preventScroll: true })
  }

  query.oninput = search
  query.onkeydown = event => {
    if (event.isComposing || results.hidden || !results.querySelector('button')) return
    if (event.key === 'Enter') results.children[chosen].click()
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    results.children[chosen].classList.remove('selected')
    const length = results.children.length
    chosen = (chosen + (event.key === 'ArrowDown' ? 1 : -1) + length) % length
    results.children[chosen].classList.add('selected')
    results.children[chosen].scrollIntoView({ block: 'nearest' })
  }
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.repeat || event.altKey || event.shiftKey) return
    const rect = stage.getBoundingClientRect()
    if (
      rect.top > innerHeight ||
      rect.bottom < 80 ||
      $('.site-header').classList.contains('expanded')
    )
      return
    if (event.ctrlKey && (event.code === 'Space' || event.code === 'KeyK')) {
      event.preventDefault()
      if (launcher.inert || event.code === 'Space') toggleLauncher()
      if (event.code === 'KeyK') query.focus({ preventScroll: true })
      stage.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Escape' && stage.contains(event.target) && !launcher.inert) {
      event.preventDefault()
      if (!results.hidden) {
        query.value = ''
        search()
        query.focus()
      } else if (grouped) {
        showApps(Boolean(folder))
        $('#group').focus()
      } else toggleLauncher()
    }
  })
  $('#group').onclick = () => showApps(!grouped)
  $('#apps').onclick = () => showApps(false)
  $('#hide').onclick = restore.onclick = $('.hint').onclick = toggleLauncher

  function reorder(from, to) {
    const offset = page * rows * columns
    const [moving] = order.splice(offset + from, 1)
    order.splice(offset + to, 0, moving)
  }

  grid.onkeydown = event => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: columns, ArrowUp: -columns }[event.key]
    if (!delta || !event.altKey || grouped || drag) return
    event.preventDefault()
    const from = [...grid.children].indexOf(event.target)
    const to = from + delta
    if (from < 0 || !grid.children[to]) return
    reorder(from, to)
    renderGrid()
    grid.children[to].focus({ preventScroll: true })
  }

  // Keep pointer capture on the grid so moving a button cannot interrupt a drag.
  let drag
  grid.onpointerdown = event => {
    const target = event.target.closest('.sortable')
    if (!target || !event.isPrimary || event.button !== 0) return
    if (event.pointerType === 'touch' && !event.target.closest('.app-icon')) return
    drag = { target, id: event.pointerId, startX: event.clientX, startY: event.clientY }
  }
  grid.onpointermove = event => {
    if (event.pointerId !== drag?.id || !(event.buttons & 1)) return
    const { target, startX, startY } = drag
    const dx = event.clientX - startX
    const dy = event.clientY - startY
    if (!drag.slots) {
      if (Math.hypot(dx, dy) < 6) return
      grid.setPointerCapture(event.pointerId)
      drag.slots = [...grid.children].map(el => {
        el.getAnimations().forEach(animation => animation.cancel())
        return el.getBoundingClientRect()
      })
      drag.index = [...grid.children].indexOf(target)
      drag.origin = drag.slots[drag.index]
      target.classList.add('dragging')
    }
    const next = drag.slots.findIndex(
      rect =>
        event.clientX >= rect.left &&
        event.clientX < rect.right &&
        event.clientY >= rect.top &&
        event.clientY < rect.bottom
    )
    if (next >= 0 && next !== drag.index) {
      const before = [...grid.children].map(el => el.getBoundingClientRect())
      const old = [...grid.children]
      reorder(drag.index, next)
      grid.insertBefore(target, grid.children[next + (next > drag.index ? 1 : 0)] ?? null)
      drag.index = next
      if (!reduce.matches)
        [...grid.children].forEach((el, i) => {
          if (el === target) return
          const from = before[old.indexOf(el)]
          const to = drag.slots[i]
          el.getAnimations().forEach(animation => animation.cancel())
          el.animate(
            [
              { transform: `translate(${from.x - to.x}px,${from.y - to.y}px)` },
              { transform: 'none' },
            ],
            { duration: 250, easing: 'cubic-bezier(.2,.85,.25,1)' }
          )
        })
    }
    const slot = drag.slots[drag.index]
    const tilt = reduce.matches ? 0 : Math.max(-9, Math.min(9, event.movementX / 2))
    target.style.setProperty('--tilt', `${tilt}deg`)
    target.style.transform = `translate(${dx + drag.origin.x - slot.x}px,${dy + drag.origin.y - slot.y}px)`
  }
  function drop() {
    if (!drag) return
    drag.target.classList.remove('dragging')
    drag.target.style.transform = ''
    drag = null
  }
  grid.onpointerup = grid.onpointercancel = drop
  grid.onlostpointercapture = event => {
    // Touch implicitly captures on the icon first; its release bubbles up during handoff.
    if (event.target === grid && event.pointerId === drag?.id) drop()
  }
  grid.onpointerleave = () => {
    if (!drag?.slots) drop()
  }

  function resize() {
    const styles = getComputedStyle(stage)
    const cols = Number(styles.getPropertyValue('--cols'))
    const lines = Number(styles.getPropertyValue('--rows'))
    if (columns === cols && rows === lines) return
    drop()
    const first = !columns
    columns = cols
    rows = lines
    renderGrid(first)
  }

  function localize() {
    query.placeholder = local('搜索应用和文件…', 'Search apps and files…')
    notice.replaceChildren()
    if (grouped || grid.childElementCount) renderGrid()
    search()
  }

  $('#files').onclick = () => {
    query.value = '.webp'
    search()
    query.focus({ preventScroll: true })
    query.select()
  }

  for (const index of [8, 1, 25, 5, 24]) {
    const app = apps[index]
    const shortcut = button(app.name, () => preview(app))
    shortcut.append(icon(app))
    $('.dock').append(shortcut)
  }
  launcher.hidden = false
  localize()
  resize()
  window.addEventListener('resize', resize)
  document.addEventListener('localechange', localize)
})()
