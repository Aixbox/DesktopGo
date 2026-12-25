import type { AppLanguage } from '@/types'
import { version as bundledVersion } from '../../../../package.json'

// Static allowlist: Vite embeds these strings, never the user's filesystem.
const guides = import.meta.glob('/docs/USER_GUIDE.{zh-CN,en}.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>
const releases = import.meta.glob('/docs/RELEASE_NOTES/v*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>

export { bundledVersion }
export type HelpQuery = {
  query: string
  language: AppLanguage
  version?: string
  source?: 'guide' | 'release' | 'all'
  page?: number
}

// These are supplied by the trusted local picker, never by tool arguments.
export type LocalDocument = {
  id: string
  version: string
  language: AppLanguage
  text: string
}
export type HelpGrant = {
  documents: readonly LocalDocument[]
  permits: (document: LocalDocument) => boolean
}

export interface HelpCitation {
  source: 'guide' | 'release' | 'authorized'
  document: string
  version: string
  language: AppLanguage
  heading: string
  line: number
  excerpt: string
}

// Release notes are published in Chinese. English highlights are editorial
// summaries linked to the original release, not quotes or a current guide.
const highlights: Record<string, string> = {
  '0.1.0': 'Open the launchpad with Ctrl + Space or the tray icon.',
  '1.0.0': 'Global launchpad shortcut, tray support and automatic hiding on focus loss.',
  '1.0.1': 'Fixes for Windows special icons such as Recycle Bin and This PC.',
  '1.0.2': 'Window activation, focus protection and drag handling improvements.',
  '1.0.3': 'Windows Shell context menus for icons, search results and the Dock.',
  '1.0.4': 'Drag and drop to import items; rename icons without changing source files.',
  '1.0.5': 'AI layout assistant and Everything file search.',
  '1.0.6': 'Built-in wallpapers and improved Windows app discovery.',
  '1.0.7': 'Open the launchpad from the tray; silent startup at login.',
  '1.0.8': 'Single instance: launching again activates the existing window.',
  '1.0.9': 'Drag feedback and multi-cell folder placement preview.',
  '1.1.0':
    'Standalone search shortcut (Ctrl+Ctrl), file dialog companion search, drawer mode and layout history.',
}

const concepts = [
  [
    '文件对话框伴随搜索',
    '伴随搜索',
    '文件对话框',
    'file dialog companion search',
    'companion search',
    'companion',
    'file dialog',
    'standard windows open',
  ],
  ['快捷键', '热键', 'shortcut', 'hotkey'],
  ['独立搜索框', 'standalone search'],
  ['启动台', 'launchpad'],
  ['备份', 'backup'],
  ['恢复', 'restore'],
  ['壁纸', 'wallpaper'],
  ['布局', 'layout'],
  ['抽屉', 'drawer'],
  ['版本说明', '发布说明', 'release notes', 'what’s new', "what's new", '更新内容'],
]

function terms(query: string) {
  let rest = query.toLowerCase()
  const groups: string[][] = []
  for (const concept of concepts) {
    if (concept.some(term => rest.includes(term))) {
      groups.push(concept)
      for (const term of concept) rest = rest.split(term).join(' ')
    }
  }
  const words =
    rest
      .replace(/为什么|没出现|怎么|如何|不可用|无法|设置好了吗/gu, ' ')
      .match(/[\p{Script=Han}]{2,}|[a-z0-9+]{2,}/gu) ?? []
  for (const word of words) {
    if (
      ![
        'why',
        'is',
        'the',
        'my',
        'how',
        'do',
        'to',
        'not',
        'showing',
        'up',
        'does',
        'work',
        'can',
        'what',
        'in',
        'for',
        'desktopgo',
      ].includes(word)
    )
      groups.push([word])
  }
  return groups
}

export function normalizeHelpVersion(value: unknown) {
  return typeof value === 'string' &&
    /^v?\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-zA-Z0-9.-]{1,32})?$/.test(value)
    ? value.replace(/^v/, '')
    : null
}

export function validHelpQuery(value: unknown): value is HelpQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const q = value as HelpQuery
  return (
    Object.keys(q).every(key => ['query', 'version', 'language', 'source', 'page'].includes(key)) &&
    typeof q.query === 'string' &&
    q.query.trim().length > 0 &&
    q.query.length <= 160 &&
    (q.language === 'zh' || q.language === 'en') &&
    (q.version === undefined || !!normalizeHelpVersion(q.version)) &&
    (q.source === undefined || ['guide', 'release', 'all'].includes(q.source)) &&
    (q.page === undefined || (Number.isInteger(q.page) && q.page >= 0 && q.page < 1000))
  )
}

/** Local view only when grant is provided. Do not persist or send local excerpts. */
export function searchLocalHelp(request: HelpQuery, grant?: HelpGrant) {
  if (!validHelpQuery(request)) throw new TypeError('invalid_help_query')
  const { query, language, source = 'all', page = 0 } = request
  const mentioned = query.match(/v?\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?/g) ?? []
  const version = normalizeHelpVersion(request.version ?? mentioned[0] ?? bundledVersion)
  if (!version || mentioned.some(value => normalizeHelpVersion(value) !== version)) {
    throw new TypeError('ambiguous_help_version')
  }
  const keywords = mentioned.reduce((text, value) => text.replace(value, ' '), query).trim()
  const groups = terms(keywords || 'release notes')
  const matches: { score: number; citation: HelpCitation }[] = []
  let available = false
  const index = (
    document: string,
    text: string,
    kind: HelpCitation['source'],
    lang: AppLanguage
  ) => {
    available = true
    let heading = ''
    const lines = text.split(/\r?\n/)
    lines.forEach((raw, i) => {
      const line = raw.trim()
      if (!line) return
      if (/^#{1,6} /.test(line)) heading = line.replace(/^#+ /, '')
      const lower = line.toLowerCase()
      const release = kind === 'release' && i === 0
      const title = release ? '版本说明 发布说明 release notes' : heading.toLowerCase()
      let score = 0
      for (const group of groups) {
        if (group.some(word => lower.includes(word))) score += 5
        else if (group.some(word => title.includes(word))) score += 2
        else return
      }
      if (!score) return
      if (lang === language) score += 3
      if (lower.includes(query.toLowerCase())) score += 2
      if (line.startsWith('#')) score -= 2
      const first = groups
        .flat()
        .map(word => lower.indexOf(word))
        .filter(n => n >= 0)
      const start = first.length ? Math.max(0, Math.min(...first) - 80) : 0
      matches.push({
        score,
        citation: {
          source: kind,
          document,
          version,
          language: lang,
          heading: heading.slice(0, 90),
          line: i + 1,
          excerpt: line.slice(start, start + 260),
        },
      })
    })
  }
  if (source !== 'release' && version === bundledVersion) {
    for (const [path, text] of Object.entries(guides)) {
      index(path.slice(1), text, 'guide', path.endsWith('.en.md') ? 'en' : 'zh')
    }
  }
  if (source !== 'guide') {
    const path = `/docs/RELEASE_NOTES/v${version}.md`
    const text = releases[path]
    if (text && text.split(/\r?\n/, 1)[0].split(/\s+/).includes(`v${version}`)) {
      index(path.slice(1), text, 'release', 'zh')
      if (highlights[version])
        index(
          path.slice(1),
          `Release notes (English summary): ${highlights[version]}`,
          'release',
          'en'
        )
    }
  }
  if (source === 'all' && grant) {
    for (const doc of grant.documents.slice(0, 8)) {
      if (
        grant.permits(doc) !== true ||
        !/^[\w-]{1,48}$/.test(doc.id) ||
        normalizeHelpVersion(doc.version) !== version ||
        !['en', 'zh'].includes(doc.language) ||
        typeof doc.text !== 'string' ||
        doc.text.length > 65536
      )
        continue
      index(doc.id, doc.text, 'authorized', doc.language)
    }
  }
  const start = page * 5
  const citations = matches
    .sort((a, b) => b.score - a.score)
    .slice(start, start + 5)
    .map(m => m.citation)
  return {
    version,
    historical: version !== bundledVersion,
    citations,
    status: !available ? 'version_unavailable' : !citations.length ? 'no_evidence' : 'matched',
    nextPage: matches.length > start + 5 ? page + 1 : null,
  } as const
}

// The runtime cannot supply a document, path, grant or source callback here.
export function searchBundledHelp(request: HelpQuery) {
  return searchLocalHelp(request)
}
