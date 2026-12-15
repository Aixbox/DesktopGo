;(() => {
  const $ = selector => document.querySelector(selector)
  const header = $('.site-header')
  const menuToggle = $('#menu-toggle')

  function updateHeader() {
    header.classList.toggle('solid', scrollY > 24 || header.classList.contains('expanded'))
  }

  function toggleMenu(open) {
    header.classList.toggle('expanded', open)
    menuToggle.setAttribute('aria-expanded', open)
    updateHeader()
  }

  menuToggle.onclick = () => toggleMenu(!header.classList.contains('expanded'))
  document.addEventListener('click', event => {
    if (!menuToggle.contains(event.target)) toggleMenu(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && header.classList.contains('expanded')) {
      toggleMenu(false)
      menuToggle.focus()
    }
  })
  window.addEventListener('scroll', updateHeader, { passive: true })
  matchMedia('(max-width: 900px)').onchange = () => toggleMenu(false)
  updateHeader()

  const scenes = [...document.querySelectorAll('[data-scene]')]
  let current = 0
  async function chooseScene(index) {
    current = index
    const name = scenes[index].dataset.scene
    const image = $(`[data-wall="${name}"]`)
    if (image && !image.src) image.src = `assets/images/${name}.webp`
    if (image) {
      try {
        await image.decode()
      } catch {
        if (current === index) chooseScene(0)
        return
      }
    }
    if (current !== index) return
    document.documentElement.dataset.time = name
    scenes.forEach((button, i) => button.setAttribute('aria-pressed', i === index))
  }
  scenes.forEach((button, i) => (button.onclick = () => chooseScene(i)))
  $('#wallpaper').onclick = () => chooseScene((current + 1) % scenes.length)

  const showcase = $('.showcase')
  const chapters = [...document.querySelectorAll('.chapters article')]
  const artwork = document.querySelectorAll('.art')
  const playback = $('#playback-toggle')
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const progress = $('.timeline i')
  const duration = 5500
  let step = 0
  let playing = false
  let timer
  let started
  let remaining = duration

  function updatePlayback() {
    const en = document.documentElement.lang === 'en'
    const label = playing ? (en ? 'Pause demo' : '暂停演示') : en ? 'Play demo' : '播放演示'
    playback.setAttribute('aria-label', label)
    playback.title = label
    playback.querySelector('use').setAttribute('href', playing ? '#pause' : '#play')
  }

  function play(active) {
    clearTimeout(timer)
    if (playing) remaining -= performance.now() - started
    playing = active
    if (active) {
      started = performance.now()
      timer = setTimeout(() => {
        const next = (step + 1) % chapters.length
        showStep(next, next !== 0)
      }, remaining)
    }
    showcase.classList.toggle('playing', playing)
    progress.style.animationPlayState = active ? 'running' : 'paused'
    updatePlayback()
  }

  function showStep(index, autoplay = false) {
    play(false)
    remaining = duration
    step = (index + chapters.length) % chapters.length
    chapters.forEach((chapter, i) => {
      chapter.classList.toggle('active', step === i)
      chapter.querySelector('button').setAttribute('aria-expanded', step === i)
      chapter.querySelector('div').inert = step !== i
      artwork[i].hidden = step !== i
    })
    showcase.dataset.step = step
    $('.counter').textContent = `0${step + 1} / 04`
    progress.style.animation = 'none'
    // Restart the timeline on chapter changes; pause/resume retains its exact position.
    void progress.offsetWidth
    progress.style.animation = `elapsed ${duration}ms linear both paused`
    play(autoplay)
  }
  chapters.forEach((chapter, i) => (chapter.querySelector('button').onclick = () => showStep(i)))
  playback.onclick = () => play(!playing)
  $('#next').onclick = () => showStep(step + 1)
  $('#prev').onclick = () => showStep(step - 1)
  $('.watch').onclick = () => showStep(0, true)
  reduce.onchange = () => play(false)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) play(false)
  })
  function followChapter() {
    const target = chapters.findIndex(chapter => chapter.id && `#${chapter.id}` === location.hash)
    if (target >= 0) showStep(target)
  }
  window.addEventListener('hashchange', followChapter)
  showStep(0)
  followChapter()

  if ('IntersectionObserver' in window && !reduce.matches) {
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.classList.add('revealed')
          observer.unobserve(entry.target)
        }
      },
      { threshold: 0.08 }
    )
    document.querySelectorAll('.section, .get').forEach(el => observer.observe(el))
  }

  const storageKey = 'desktopgo:landing-language'
  const metadata = $('#structuredData')
  const schema = JSON.parse(metadata.textContent)
  if (/^https?:$/.test(location.protocol)) {
    const url = new URL(location.pathname, location.origin).href
    schema.url = schema.mainEntityOfPage = $('#canonicalLink').href = url
    schema['@id'] = `${url}#software`
    schema.image = new URL(schema.image, url).href
    schema.screenshot = schema.screenshot.map(path => new URL(path, url).href)
    $('#ogImage').content = $('#twitterImage').content = schema.image
    $('#ogUrl').content = $('#twitterUrl').content = url
  }
  const textNodes = [...document.querySelectorAll('[data-en]')].map(el => [el, el.textContent])
  const labels = [...document.querySelectorAll('[data-en-label]')].map(el => [
    el,
    el.getAttribute('aria-label'),
  ])

  function language(lang) {
    const en = lang === 'en'
    document.documentElement.lang = en ? 'en' : 'zh-CN'
    for (const [el, zh] of textNodes) el.textContent = en ? el.dataset.en : zh
    for (const [el, zh] of labels) {
      const label = en ? el.dataset.enLabel : zh
      el.setAttribute('aria-label', label)
      if (el.matches('button')) el.title = label
    }
    $('[data-guide]').href =
      `https://github.com/Aixbox/DesktopGo/blob/master/docs/USER_GUIDE.${en ? 'en' : 'zh-CN'}.md`
    const title = en ? 'DesktopGo - Windows Desktop Launcher' : 'DesktopGo - Windows 桌面启动器'
    const description = en
      ? 'DesktopGo is a lightweight Windows launcher with fast app access, Everything file search and AI organization.'
      : schema.description
    const keywords = en
      ? 'DesktopGo, Windows launcher, Launchpad for Windows, desktop icon organizer, file search, Everything search'
      : schema.keywords.join(', ')
    const alt = en ? 'DesktopGo launchpad preview' : 'DesktopGo 启动台预览'
    document.title = title
    $('#ogLocale').content = en ? 'en_US' : 'zh_CN'
    $('[property="og:locale:alternate"]').content = en ? 'zh_CN' : 'en_US'
    const meta = { title, description, keywords, alt }
    document.querySelectorAll('meta[data-meta]').forEach(el => (el.content = meta[el.dataset.meta]))
    metadata.textContent = JSON.stringify({
      ...schema,
      inLanguage: document.documentElement.lang,
      description,
      keywords: keywords.split(', '),
      featureList: chapters.map(chapter => chapter.querySelector('button span').textContent),
    })
    updatePlayback()
    document.dispatchEvent(new Event('localechange'))
  }
  let preferred = navigator.language.startsWith('zh') ? 'zh' : 'en'
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored === 'zh' || stored === 'en') preferred = stored
  } catch {
    /* Storage may be disabled. */
  }
  language(preferred)
  $('#language').onclick = () => {
    const next = document.documentElement.lang === 'en' ? 'zh' : 'en'
    language(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      /* Keep the session language. */
    }
  }
})()
