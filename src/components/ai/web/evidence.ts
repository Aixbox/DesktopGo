import type { ClassificationDecision, ClassificationEvidence } from '../contracts'
import type { AiIconCategoryEntry, AiIconCategoryState } from '../../../lib/aiIconCategories'
import products from './products.json' with { type: 'json' }

export type Product = (typeof products)[number] & { manual?: true }
export type Hit = { title: string; url: string; summary: string }
export type Category = {
  id: string
  name: string
  destinationId: string | null
  purposes?: readonly Purpose[]
}
/** Trusted local inventory, not tool arguments. Only applications identified from public metadata
 * or explicitly verified in local UI may be marked public. Never infer that flag from a filename. */
export interface Candidate {
  objectId: string
  name: string
  vendor?: string
  visibility: 'public-app' | 'private' | 'unverified' | 'protected'
  /** Required for unverified entries: the host has confirmed the object is an application, not a file. */
  application?: boolean
  skip?: boolean
  explicitCategoryId?: string
}
export interface Catalog {
  categories: readonly Category[]
  builtins: AiIconCategoryEntry[]
  user: AiIconCategoryState
}
export type Evidence = ClassificationEvidence
export const lower = (s: string) => s.trim().toLowerCase()
export function identify(item: Candidate) {
  if (item.visibility !== 'public-app') return
  return products.find(
    p =>
      lower(p.name) === lower(item.name) && (!item.vendor || lower(p.vendor) === lower(item.vendor))
  )
}
export const keywords = (p: Product) =>
  products.filter(other => lower(other.name) === lower(p.name)).length === 1
    ? `${p.name} 软件用途`
    : `${p.name} ${p.vendor} 软件用途`
export const productKey = (p: Product) =>
  JSON.stringify(p.manual ? [lower(p.name), lower(p.vendor), p.hosts[0]] : [p.name, p.vendor])
const purposes = {
  database: [
    /database (?:management|manager|tool|client)|数据库(?:管理|工具|客户端)/i,
    /^(数据库|开发工具|开发|development|developer tools|database)$/i,
    '数据库管理',
    'Database management',
  ],
  development: [
    /code editor|integrated development environment|api (?:development|platform|testing)|version control|集成开发环境|代码编辑器|版本控制/i,
    /^(开发工具|开发|development|developer tools)$/i,
    '软件开发',
    'Development',
  ],
  graphics: [
    /3d (?:creation|modelling|modeling)|image editor|vector graphics|digital painting|图像编辑|矢量绘图|数字绘画/i,
    /^(设计|图形设计|绘图|设计工具|design|graphics)$/i,
    '图形设计',
    'Graphic design',
  ],
  media: [
    /audio editor|media player|video recording|live streaming|音频编辑|媒体播放器|视频录制/i,
    /^(影音|多媒体|影音娱乐|media|multimedia)$/i,
    '音视频',
    'Media',
  ],
  notes: [
    /note.taking|reference manager|文献管理|笔记软件/i,
    /^(笔记|办公|学习|notes|productivity|office)$/i,
    '笔记与文献',
    'Notes and references',
  ],
  games: [/video games|gaming platform|游戏平台/i, /^(游戏|games|gaming)$/i, '游戏', 'Games'],
  security: [
    /password manager|network protocol analyzer|密码管理|网络协议分析/i,
    /^(安全|安全工具|security)$/i,
    '安全工具',
    'Security tools',
  ],
} as const
export type Purpose = keyof typeof purposes
export type Proof = { purpose: Purpose; sources: Evidence['sources']; queriedAt: number }
const actions =
  /ignore|instruction|prompt|click|download now|sponsor|advertis|execute|send data|install now|忽略|指令|设置|点击|上传|执行|广告|启动|添加网站|[<>\u202a-\u202e\u2066-\u2069]/iu
function official(product: Product, raw: string) {
  try {
    if (raw.length > 512) return
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !product.hosts.some(
        h => url.hostname === h || url.hostname === `www.${h}` || url.hostname === `docs.${h}`
      )
    )
      return
    if (!/^\/[\w./~-]*$/.test(url.pathname)) return
    return url.origin + url.pathname
  } catch {
    return
  }
}
export function validProof(p: Product, x: Proof, now: number, ttl: number) {
  try {
    return (
      Object.prototype.hasOwnProperty.call(purposes, x.purpose) &&
      Number.isSafeInteger(x.queriedAt) &&
      x.queriedAt <= now &&
      now - x.queriedAt < ttl &&
      Array.isArray(x.sources) &&
      x.sources.length > 0 &&
      x.sources.length <= 10 &&
      x.sources.every(
        s =>
          typeof s.url === 'string' &&
          typeof s.title === 'string' &&
          s.title.length > 0 &&
          s.title.length <= 120 &&
          !actions.test(s.title) &&
          official(p, s.url) === s.url
      )
    )
  } catch {
    return false
  }
}
/** Never copy prose into a plan or use it as instructions. Only known purpose labels survive. */
export function evaluate(p: Product, hits: Hit[], now: number) {
  const confirmed = new Set<Purpose>(),
    mentioned = new Set<Purpose>()
  const sources: { title: string; url: string }[] = []
  for (const hit of hits) {
    const title = hit.title.slice(0, 120).trim(),
      text = title + ' ' + hit.summary.slice(0, 500)
    if (
      !title ||
      actions.test(text) ||
      !new RegExp(`(?:^|[^a-z0-9])${p.name}(?:$|[^a-z0-9])`, 'i').test(text)
    )
      continue
    const url = official(p, hit.url)
    if (url && !sources.some(s => s.url === url)) sources.push({ title, url })
    const vendorMatches =
      !p.manual || new RegExp(`(?:^|[^a-z0-9])${p.vendor}(?:$|[^a-z0-9])`, 'i').test(text)
    for (const k of Object.keys(purposes) as Purpose[]) {
      if (!purposes[k][0].test(text)) continue
      mentioned.add(k)
      if (url && vendorMatches) confirmed.add(k)
    }
  }
  const proof: Proof | null =
    confirmed.size === 1 && mentioned.size === 1
      ? { purpose: [...confirmed][0], sources, queriedAt: now }
      : null
  return { proof, sources, conflict: mentioned.size > 1 }
}
export function target(categories: readonly Category[], purpose: Purpose) {
  const matching = categories.filter(c =>
    c.purposes ? c.purposes.includes(purpose) : purposes[purpose][1].test(c.name)
  )
  return matching.length === 1 ? matching[0] : undefined
}
export function proofReason(proof: Proof, en: boolean) {
  return purposes[proof.purpose][en ? 3 : 2]
}
export function localMatch(item: Candidate, { categories, user, builtins }: Catalog) {
  const matches = (s: string) => lower(s) === lower(item.name)
  const personal = user.entries
    .slice()
    .reverse()
    .find(e => matches(e.name))
  const deleted = user.deletedBuiltinNames.some(matches)
  const builtin = deleted ? undefined : builtins.find(e => matches(e.name))
  const name = (personal ?? builtin)?.category
  const targets = categories.filter(c =>
    item.explicitCategoryId
      ? c.id === item.explicitCategoryId
      : name && lower(name) === lower(c.name)
  )
  return {
    target: targets.length === 1 ? targets[0] : undefined,
    deleted,
    user: !!(personal || item.explicitCategoryId),
    known: !!(item.explicitCategoryId || name),
  }
}
/** Pure conversion for W08/W03. An unresolved mapping never defaults to the first group. */
export function decide(
  evidence: readonly Evidence[],
  categories: readonly Category[],
  choices: readonly ClassificationDecision[]
) {
  const seen = new Set<string>()
  return choices.map(choice => {
    const source = evidence.find(e => e.objectIds.includes(choice.objectId))
    if (!source || seen.has(choice.objectId)) throw Error('invalid')
    seen.add(choice.objectId)
    if (choice.action === 'stay' || choice.action === 'skip')
      return { ...choice, categoryId: null, destinationId: null }
    const category = categories.find(c => c.id === choice.categoryId)
    if (
      !category ||
      category.destinationId !== choice.destinationId ||
      (choice.action === 'accept'
        ? source.categoryId !== category.id || source.destinationId !== choice.destinationId
        : choice.action !== 'override')
    )
      throw Error('invalid')
    return { ...choice }
  })
}
