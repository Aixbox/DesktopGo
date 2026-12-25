import { useState, useSyncExternalStore } from 'react'
import type { Conversation } from '../conversation/controller'
import { isLayout, type Choice } from '../conversation/scope'
import { HelpCard, type HelpTopic } from '../help/index'
import { AutomationManager } from '../automation/index'
import { PreferenceEditor } from '../preferences/PreferenceEditor'
import { SkillManager } from '../skills/index'
import { ScenarioManager } from '../scenarios/ScenarioManager'
import { WallpaperThemeCard } from '../visual/index'
import { ModelUpdateCard } from './modelUpdate/index'
import { BackupGuide } from './backup/index'
import { SearchResultCard, SearchPreferencePreview } from './search/index'
import { OptionsEditor } from './search/OptionsEditor'
import { locate } from './navigation'
import type { ProductKind, ProductTask } from './task'

const productLabels = {
  help: ['诊断与帮助', 'Diagnostics & help'],
  search: ['本机搜索与打开', 'Search & open locally'],
  backup: ['完整备份与恢复', 'Backup & restore'],
  models: ['更新与模型', 'Updates & models'],
  skills: ['整理技能', 'Skills'],
  scenes: ['场景方案（双布局、外观和搜索）', 'Scenes (both layouts, appearance and search)'],
  preferences: ['偏好与保护', 'Preferences & protection'],
  visual: ['分析当前壁纸', 'Analyze current wallpaper'],
  automation: ['自动归组与提醒', 'Automation & reminders'],
} as const
const topics: Record<HelpTopic, [string, string]> = {
  companion: ['伴随搜索', 'Companion search'],
  service: ['搜索服务', 'Search service'],
  launchpadShortcut: ['启动台快捷键', 'Launchpad shortcut'],
  searchShortcut: ['搜索快捷键', 'Search shortcut'],
}
const helpTopic = (text: string): HelpTopic =>
  /启动台|launchpad/i.test(text)
    ? 'launchpadShortcut'
    : /快捷键|shortcut/i.test(text)
      ? 'searchShortcut'
      : /服务|everything|service/i.test(text)
        ? 'service'
        : 'companion'
type Props = { c: Conversation; en: boolean; disabled: boolean }
export function Products({ c, en, disabled }: Props) {
  const s = useSyncExternalStore(c.subscribe, c.get),
    { choice, product, locked, backup } = s.selection
  const label = (k: ProductKind) => productLabels[k][en ? 1 : 0]
  const open = async (kind: ProductKind) => {
    const target: Choice =
      kind === 'skills' && isLayout(choice)
        ? choice
        : { kind: kind === 'scenes' || kind === 'visual' ? 'settings' : 'chat' }
    c.choose(target, { product: kind, web: kind === 'skills' && s.selection.web })
    await c.localProduct(en)
    const p = c.get().product
    if (kind === 'models' && p) {
      await p.call('product.version')
      await p.call('product.models')
    }
  }
  return (
    <section className="space-y-2" aria-label={en ? 'Local tools' : '本机工具'}>
      <fieldset className="flex flex-wrap items-center gap-1" disabled={disabled || !!s.pending}>
        {Object.keys(productLabels).map(k => {
          const kind = k as ProductKind
          return (
            <button
              type="button"
              key={k}
              aria-pressed={product === kind}
              className={product === kind ? 'bg-muted text-foreground' : ''}
              disabled={
                (locked && !(kind === 'skills' && isLayout(choice))) ||
                (!!s.plan && s.plan.state === 'preview')
              }
              onClick={() => void c.safely(() => open(kind))}
            >
              {label(kind)}
            </button>
          )
        })}
        <label>
          <input
            type="checkbox"
            checked={!!backup}
            disabled={!!s.plan}
            onChange={e => c.choose(choice, { backup: e.target.checked })}
          />
          {en ? 'Require full backup before applying' : '应用前必须完整备份'}
        </label>
      </fieldset>
      {c.requiresBackup()&&<p role="status">{en?'Full ZIP backup required for each plan. Actions without a backup gate are blocked: model changes, installation, saving scenes, skills or preferences, remembering categories, automation writes and legacy plans. Stop or revoke remains available.':'每次应用方案须先完成完整 ZIP 备份。模型切换、安装、保存场景、技能或偏好、记住分类、自动化写入和旧方案不支持此流程，已禁止；仍可停止或撤权。'}</p>}
      {product && (
        <div className="space-y-2 rounded-lg border border-border p-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{label(product)}</strong>
            <span>
              {en
                ? 'Local tools · chat uses the configured provider'
                : '本机工具 · 发消息使用已配置模型'}
            </span>
            <button
              type="button"
              disabled={disabled || s.plan?.state === 'preview'}
              onClick={() => void c.safely(() => open(product))}
            >
              {en ? 'Reload' : '重新加载'}
            </button>
            <button
              type="button"
              onClick={() =>
                c.choose(product === 'skills' ? choice : { kind: 'chat' }, { product: undefined })
              }
            >
              {en ? 'Stop & close' : '停止并关闭'}
            </button>
          </div>
          {s.selection.suggest && (
            <p>
              {en
                ? 'Read only. Exit suggestion mode to preview changes.'
                : '仅建议模式只读。退出该模式后可预览变更。'}
            </p>
          )}
          {product === 'skills' && !isLayout(choice) && (
            <p>
              {en
                ? 'Select the current container or a layout, then reopen Skills for a scoped preview.'
                : '请先选择当前容器、图标选区或整个布局，再打开整理技能进行预览。'}
            </p>
          )}
          {s.product && !s.product.signal.aborted && (
            <ProductCard
              key={s.product.id}
              c={c}
              en={en}
              disabled={disabled || !!s.pending}
              p={s.product}
            />
          )}
        </div>
      )}
    </section>
  )
}
function ProductCard({ p, c, en, disabled }: Props & { p: ProductTask }) {
  const [query, setQuery] = useState(''),
    [apps, setApps] = useState(true),
    [match, setMatch] = useState(false)
  const s = c.get(),
    { state: v, models, visual, scenes } = p,
    language = en ? 'en' : 'zh'
  const run = (job: () => Promise<unknown>) => void c.safely(job)
  const call = (id: string, args?: unknown) => run(() => p.call(id, args))
  const readonly = s.selection.suggest,
    blocked = disabled || readonly || !!s.plan,
    backup=c.requiresBackup()
  const input = (
    <input
      className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1"
      aria-label={en ? 'Question or keyword' : '问题或关键词'}
      placeholder={en ? 'Question or keyword' : '问题或关键词'}
      maxLength={160}
      value={query}
      onChange={e => setQuery(e.target.value)}
    />
  )
  const search = (offset = 0) =>
    call('search.local', {
      keyword: query,
      offset,
      includeFoldersInMatch: match,
      ...(apps ? { filters: ['executables', 'folders'] } : {}),
      maxResultsPerPage: 20,
    })
  return (
    <>
      {v.notice && v.notice!=='backup-required' && (
        <p role="status">
          {v.notice === 'unchanged'
            ? en
              ? 'No changes'
              : '没有变更'
            : en
              ? 'Personal review required below. No action taken.'
              : '请在下方本人核对，尚未执行。'}
        </p>
      )}
      {p.kind === 'help' && (
        <fieldset disabled={disabled} className="space-y-2">
          <div className="flex flex-wrap gap-1">
            {input}
            <button
              type="button"
              disabled={!query.trim()}
              onClick={() => call('help.search', { query })}
            >
              {en ? 'Search guides' : '查本版资料'}
            </button>
            <button
              type="button"
              onClick={() => call('help.diagnose', { topic: helpTopic(query) })}
            >
              {en ? 'Diagnose' : '诊断问题'}
            </button>
          </div>
          {Object.entries(topics).map(([topic, name]) => (
            <button type="button" key={topic} onClick={() => call('help.diagnose', { topic })}>
              {name[en ? 1 : 0]}
            </button>
          ))}
          {v.diagnosis && (
            <HelpCard
              language={language}
              diagnosis={v.diagnosis}
              onLocate={d => run(() => locate(d.settingId))}
            />
          )}
          {v.results && v.query && (
            <HelpCard
              language={language}
              results={v.results}
              onPage={page => call('help.search', { query: v.query, page })}
            />
          )}
        </fieldset>
      )}
      {p.kind === 'search' && (
        <fieldset disabled={disabled} className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {input}
            <label>
              <input type="checkbox" checked={apps} onChange={e => setApps(e.target.checked)} />
              {en ? 'Apps and folders only' : '仅应用和文件夹'}
            </label>
            <label>
              <input type="checkbox" checked={match} onChange={e => setMatch(e.target.checked)} />
              {en ? 'Match parent folders' : '匹配所在目录'}
            </label>
            <button type="button" disabled={!query.trim() || !!s.plan} onClick={() => search()}>
              {en ? 'Temporary search' : '临时搜索'}
            </button>
            <button
              type="button"
              disabled={blocked}
              onClick={() => call('search.plan', { includeFoldersInMatch: match })}
            >
              {en ? 'Preview saving folder match' : '预览保存目录匹配偏好'}
            </button>
          </div>
          <OptionsEditor
            language={language}
            blocked={blocked}
            call={async (id, args) => {
              let result: unknown
              await c.safely(async () => {
                result = await p.call(id, args)
              })
              return result
            }}
          />
          {v.view && (
            <SearchResultCard
              language={language}
              view={v.view}
              readOnly={readonly}
              busy={!!s.plan}
              onReview={(page, row) => run(() => p.choose(page, row))}
              onCancel={() => p.search?.close()}
            />
          )}
          {v.view && v.nextOffset != null && (
            <button
              type="button"
              disabled={!!s.plan || !query.trim()}
              onClick={() => search(v.nextOffset!)}
            >
              {en ? 'Next' : '下一页'}
            </button>
          )}
          {s.plan?.diffs.map(d =>
            d.kind === 'action' && d.capabilityId === 'search.save' ? (
              <SearchPreferencePreview key={d.id} language={language} diff={d} />
            ) : null
          )}
        </fieldset>
      )}
      {v.backup && <BackupGuide status={v.backup} onNavigate={e => run(() => locate(e.id))} />}
      {models && (
        <ModelUpdateCard
          language={language}
          update={v.update}
          models={v.models}
          busy={disabled || readonly||backup}
          outcome={v.outcome}
          onPage={offset => call('product.models', { offset })}
          onCheck={() => run(models.check)}
          onCancel={models.cancel}
          onSettings={key => run(() => locate(key === 'ai' ? 'ai-model-connection' : 'app-update'))}
          onConfirm={a => run(() => models.confirm(a))}
        />
      )}
      {p.kind === 'preferences' && (
        <PreferenceEditor busy={blocked||backup} proposal={v.proposal} onChanged={() => c.release()} />
      )}
      {p.kind === 'automation' && <AutomationManager busy={blocked||backup} />}
      {p.store && (
        <fieldset disabled={blocked}>
          <SkillManager
            language={language}
            store={p.store}
            readOnly={backup}
            onPreview={ref =>
              run(async () => {
                if (!isLayout(s.selection.choice)) throw Error('selection')
                if (!s.web) await c.localProduct(en)
                await c.get().product?.call('skills.preview', ref)
                await c.show()
              })
            }
          />
          {v.steps?.map((row, i) => (
            <p key={i}>
              {row.step} ·{' '}
              {row.status === 'skipped' ? (en ? 'Skipped' : '已跳过') : en ? 'Previewed' : '已预览'}{' '}
              {row.reason}
            </p>
          ))}
        </fieldset>
      )}
      {scenes && (
        <fieldset disabled={disabled}>
          <ScenarioManager
            context={scenes.context}
            service={scenes.service}
            approve={scenes.approve}
            proposal={v.intent}
            initialPreview={v.scenePreview}
            reviewRequest={scenes.requested}
            captureDisabled={backup}
            showLayout={ref => run(() => scenes.showLayout(ref))}
            onChanged={() =>
              run(async () => {
                await scenes.changed()
                await c.localProduct(en)
              })
            }
          />
        </fieldset>
      )}
      {visual && (
        <fieldset disabled={disabled}>
          <WallpaperThemeCard
            review={visual.review}
            onPreview={candidate => run(() => visual.preview(candidate))}
            onEvent={visual.record}
          />
          <details>
            <summary>{en ? 'Session events' : '本次操作记录'}</summary>
            {visual.log.map((row, i) => (
              <p key={i}>
                {new Date(row.at).toLocaleTimeString()} · {row.phase}
              </p>
            ))}
            <button
              type="button"
              onClick={() => {
                visual.clear()
              }}
            >
              {en ? 'Clear' : '清除'}
            </button>
          </details>
        </fieldset>
      )}
    </>
  )
}
