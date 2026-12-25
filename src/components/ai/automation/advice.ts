import { isAiConfigReady, loadAiConfig } from '../../../lib/aiConfigStore'
import { withConnectionUsage } from '../../settings/aiUsage/ready'
import { settingsText } from '../../settings/aiUsage/messages'
import { refuse, type OperationContext } from '../contracts/index'
import { createPiHost } from '../runtime/catalog'
import { executePiAgent } from '../piAgent'
import { piConnection } from '../piTransport'
import { identify, keywords, target, type Purpose, type Candidate } from '../web/evidence'
import { createWebSettings, provider } from '../web/settings'
import { createWebTask, operation } from '../web/task'
import { caller, classification, snapshot } from './planner'
import { current, read } from './controller'
import { approved } from './approval'
import { equal } from '../plans/layout'

const purposes: Purpose[] = [
  'database',
  'development',
  'graphics',
  'media',
  'notes',
  'games',
  'security',
]
export const purposeOf = (value: string) => purposes.find(p => p === value.trim())
export type Advice = { group?: string; sources?: readonly { title: string; url: string }[] }
/** In the AI window only. One reviewed product, one recipient, one request. Neither
 * evidence nor model text is ever accepted as a move or a category write. */
export async function advise(
  id: string,
  kind: 'model' | 'web',
  signal: AbortSignal,
  confirm: (receiver: string, query: string) => boolean | Promise<boolean>,
  en: boolean,
  feedback: Parameters<typeof withConnectionUsage>[2]
): Promise<Advice> {
  const state = read(),
    g = state.grant
  if (
    !g ||
    !current(g.token) ||
    !g.suggest ||
    !g[kind] ||
    !state.history.some(e => e.token === g.token && e.unknown.includes(id))
  )
    throw Error('denied')
  const expires = Math.min(g.expires, Date.now() + 120_000)
  signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, expires - Date.now()))])
  const live = () =>
    !signal.aborted &&
    Date.now() < expires &&
    current(g.token) &&
    equal(read().grant, g) &&
    read().history.some(e => e.token === g.token && e.unknown.includes(id))
  const s = await snapshot(g.groups, signal, live)
  const match = classification(s, id)
  const candidate: Candidate = {
    objectId: id,
    name: s.apps.get(id) ?? '',
    visibility: 'public-app',
  }
  const product = identify(candidate)
  if (!product || match.known || match.deleted) throw Error('unverified')
  // Only send a constant catalog string after owner attestation, never a raw icon label.
  candidate.name = product.name
  candidate.vendor = product.vendor
  const taskId = crypto.randomUUID()
  const context: OperationContext = {
    taskId,
    sessionId: taskId,
    callerId: caller,
    source: 'automation',
    mode: 'suggest',
    layoutMode: 'scroll',
    containerId: null,
    selectedIds: [id],
    locked: true,
    scope: { allowedIds: [id], protectedIds: [], operations: kind === 'web' ? [operation] : [] },
    baseline: s.baseline,
    authorizationVersion: g.issued,
  }
  async function check() {
    if (!live() || (await snapshot(g!.groups, signal, live)).baseline !== s.baseline || !live())
      throw Error('conflict')
  }
  if (kind === 'model') {
    const config = await loadAiConfig()
    if (
      !live() ||
      !isAiConfigReady(config) ||
      !(await approved(signal, live, () =>
        confirm(`${new URL(config.baseUrl).origin} · ${config.model}`, product.name)
      ))
    )
      return {}
    await check()
    if (!equal(config, await loadAiConfig()) || !live()) throw Error('conflict')
    // Wait only after consent. First import may take long enough to invalidate
    // either the selected app or the approved connection, so re-read both.
    return withConnectionUsage(
      async sink => {
        await check()
        if (!equal(config, await loadAiConfig()) || !live()) throw Error('conflict')
        const host = createPiHost({
          now: Date.now,
          current: () => refuse('denied'),
          consume: () => refuse('denied'),
        })
        let sent = false
        const runtime = host.bind(context, {
          budget: kind => {
            if (kind !== 'model' || sent || !live()) return false
            sent = true
            return true
          },
        })
        const result = await executePiAgent({
          runtime,
          ...piConnection(config),
          config: { ...config, customPrompt: '' },
          taskType: 'classify',
          signal,
          requestId: taskId,
          emit: () => {},
          onUsage: sink.record,
          messages: [
            {
              role: 'user',
              content: `Classify public software ${JSON.stringify(product.name)}. Return only one word: ${purposes.join(', ')}, unknown.`,
            },
          ],
        })
        await check()
        if (!equal(config, await loadAiConfig()) || !live()) throw Error('conflict')
        const purpose = purposeOf(result.content)
        return { group: purpose && target(s.catalog.categories, purpose)?.name }
      },
      settingsText(en),
      feedback
    )
  }
  const query = keywords(product)
  const settings = createWebSettings()
  const before = settings.config()
  if (before.mode === 'off' || !(await approved(signal, live, () => confirm(provider, query))))
    return {}
  await check()
  if (!equal(settings.config(), before)) throw Error('conflict')
  // W06 can meter cache hits and skips during creation, before run().
  return withConnectionUsage(
    async sink => {
      await check()
      if (!equal(settings.config(), before)) throw Error('conflict')
      const web = await createWebTask(settings, {
        context,
        purpose: 'classify',
        noWeb: false,
        items: [candidate],
        categories: s.catalog.categories,
        sessionRef: taskId,
        signal,
        current: live,
        usage: sink,
        english: en,
      })
      try {
        const { queries } = web.consent()
        if (queries.length) {
          if (
            queries.length !== 1 ||
            queries[0].keywords !== query ||
            !web.approve([queries[0].queryId]).ok
          )
            throw Error('denied')
          await check()
          await web.run({ context, signal, confirmation: null, callId: crypto.randomUUID() })
        }
        await check()
        const info = web
          .evidence()
          .find(e => e.objectIds.includes(id) && (e.origin === 'web' || e.origin === 'cache'))
        return {
          group: s.catalog.categories.find(c => c.id === info?.categoryId)?.name,
          sources: info?.sources,
        }
      } finally {
        web.stop()
        await web.flushUsage()
      }
    },
    settingsText(en),
    feedback
  )
}
