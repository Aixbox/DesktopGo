import { useSyncExternalStore } from 'react'
import { ShortcutRecovery } from '../effects/ShortcutRecovery'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useI18n } from '../../../lib/i18n'
import { openAssistantSetting } from '../../settings/aiUsage/navigation'
import { WebEvidence } from '../web/WebEvidence'
import type { Conversation } from './controller'
import { isLayout, type Choice } from './scope'
import { settingTargets } from '../settings/plan'
import { textFor, statusZh } from './messages'
import { assistantModules } from './extensions'
import { Products } from '../product/Products'
import { ResourceControls } from './ResourceControls'
import { QuestionCard, PlanCard } from './Cards'

function describe(choice: Choice, t: ReturnType<typeof textFor>) {
  if (choice.kind === 'resources')
    return `${t('图标管理')} · ${t('已选')} ${choice.selectedIds.length}`
  if (choice.kind === 'versions')
    return `${t('布局库')} · ${choice.layoutMode} · ${choice.selectedIds[0] ?? t('全部版本')} ${choice.versionRevision === undefined ? '' : `v${choice.versionRevision}`}`
  if (isLayout(choice))
    return [
      t(choice.layoutMode === 'paged' ? '分页布局' : '侧栏布局'),
      'containerId' in choice ? choice.containerId : null,
      'selectedIds' in choice ? `${t('已选')} ${choice.selectedIds.length}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  return choice.kind === 'item'
    ? choice.key
    : choice.kind === 'category'
      ? choice.category
      : choice.kind === 'settings'
        ? t('设置')
        : t('仅聊天')
}
export function Assistant({
  controller: c,
  composer,
  setComposer,
  home,
  legacy,
  provider,
}: {
  controller: Conversation
  composer: string
  setComposer: (text: string) => void
  home: boolean
  legacy: boolean
  provider?: string
}) {
  const en = useI18n().language === 'en',
    t = textFor(en)
  const s = useSyncExternalStore(c.subscribe, c.get),
    { selection, active, pending, plan, web } = s,
    { choice } = selection
  const disabled = active || s.busy || !!s.review || legacy
  const scope = choice.kind === 'all' ? choice.layoutMode : choice.kind
  const linked =
    choice.kind === 'item'
      ? settingTargets([{ op: 'set', key: choice.key, value: true }]).filter(k => k !== choice.key)
      : []
  const presets = [
    ['智能整理', '按用途整理侧栏，不动 Dock', 'scroll'],
    ['外观设计', '将主题切换为深色，图标调小', 'settings'],
    ['图标管理', '查看所选图标的名称与用途', 'resources'],
    ['布局库', '比较布局版本，先不要应用', 'versions'],
    ['设置', '查看当前设置，先不要修改', 'settings'],
  ]
  function change(value: string) {
    if (value === 'resources' || value === 'versions') {
      void c.safely(() => c.openResources(value))
      return
    }
    if (value === 'container') {
      void c.safely(c.containers)
      return
    }
    if (value === 'chat' || value === 'settings') c.choose({ kind: value })
    if (value === 'paged' || value === 'scroll') c.choose({ kind: 'all', layoutMode: value })
  }
  return (
    <aside
      aria-label={t('AI 助手')}
      className="max-h-[44vh] space-y-2 overflow-y-auto px-3 py-1 text-xs text-muted-foreground [&_button]:rounded-md [&_button]:border [&_button]:border-border [&_button]:px-2 [&_button]:py-1 [&_button:hover]:bg-muted [&_button:disabled]:opacity-50"
    >
      {home && (
        <fieldset disabled={disabled} className="flex flex-wrap gap-1">
          {presets.map(([title, prompt, kind]) => (
            <button
              type="button"
              key={title}
              onClick={() => {
                if (choice.kind === 'chat') change(kind)
                setComposer(t(prompt))
              }}
            >
              {t(title)}
            </button>
          ))}
          {[...assistantModules].map(m => (
            <button
              type="button"
              key={m.id}
              onClick={() => setComposer(m.prompt[en ? 'en' : 'zh'])}
            >
              {m.title[en ? 'en' : 'zh']}
            </button>
          ))}
        </fieldset>
      )}
      <Products c={c} en={en} disabled={disabled} />
      <fieldset disabled={disabled} className="flex flex-wrap items-center gap-2">
        <select
          className="max-w-full rounded border border-border bg-background p-1"
          aria-label={t('AI 助手')}
          disabled={selection.locked}
          value={scope}
          onChange={e => change(e.target.value)}
        >
          {!['chat', 'settings', 'paged', 'scroll'].includes(scope) && (
            <option value={scope}>{describe(choice, t)}</option>
          )}
          <option value="chat">{t('仅聊天')}</option>
          <option value="scroll">{t('整个侧栏布局')}</option>
          <option value="paged">{t('整个分页布局')}</option>
          {choice.kind !== 'resources' && <option value="resources">{t('图标管理')}</option>}
          {choice.kind !== 'versions' && <option value="versions">{t('布局库')}</option>}
          <option value="settings">{t('设置')}</option>
        </select>
        <button type="button" disabled={selection.locked} onClick={() => change('container')}>
          {t('选择当前容器')}
        </button>
        <label>
          <input
            type="checkbox"
            checked={selection.locked}
            onChange={e => c.choose(choice, { locked: e.target.checked })}
          />{' '}
          {t('锁定范围')}
        </label>
        <button type="button" onClick={() => c.choose({ kind: 'chat' }, { locked: false })}>
          {t('清除范围')}
        </button>
        <label>
          <input
            type="checkbox"
            checked={selection.suggest}
            onChange={e => c.choose(choice, { suggest: e.target.checked })}
          />{' '}
          {t('仅建议')}
        </label>
        {(choice.kind === 'settings' ||
          (choice.kind === 'category' && choice.category === 'wallpaper') ||
          (choice.kind === 'item' && choice.key === 'launchpadBackgroundImage')) && (
          <label>
            <input
              type="checkbox"
              checked={!!selection.original}
              onChange={e => c.choose(choice, { original: e.target.checked })}
            />{' '}
            {t('仅本次允许读取本机壁纸原图以生成预览')}
          </label>
        )}
        {choice.kind === 'versions' && (
          <label>
            <input
              type="checkbox"
              checked={!!selection.replaceDock}
              onChange={e => c.choose(choice, { replaceDock: e.target.checked })}
            />{' '}
            {t('允许按布局版本替换固定栏')}
          </label>
        )}
        {choice.kind === 'resources' && choice.selectedIds.length > 0 && (
          <button
            type="button"
            onClick={() =>
              c.choose(
                {
                  kind: 'selection',
                  source: 'library',
                  layoutMode: choice.layoutMode,
                  containerId: null,
                  selectedIds: choice.selectedIds,
                  libraryVersion: choice.libraryVersion,
                  entryId: crypto.randomUUID(),
                },
                { locked: false }
              )
            }
          >
            {t('在布局中整理所选对象')}
          </button>
        )}
        {!!linked.length && (
          <label>
            <input
              type="checkbox"
              checked={!!selection.related}
              onChange={e => c.choose(choice, { related: e.target.checked ? linked : undefined })}
            />{' '}
            {t('修改前需允许联动设置')} · {linked.join(', ')}
          </label>
        )}
        {'selectedIds' in choice &&
          choice.layoutMode === 'scroll' &&
          ['selection', 'folder', 'icon'].includes(choice.kind) && (
            <>
              <button
                type="button"
                disabled={selection.locked}
                onClick={() => void c.safely(c.destinations)}
              >
                {t('授权移动目标')} {selection.destinationId}
              </button>
              {s.destinations?.map(o => (
                <button
                  type="button"
                  key={o.id}
                  onClick={() => c.choose(choice, { destinationId: o.id })}
                >
                  {o.label}
                </button>
              ))}
            </>
          )}
        {isLayout(choice) && (
          <>
            <span>
              {t('保护')} {s.protection ?? 'Dock'}
            </span>
            <label>
              <input
                type="checkbox"
                disabled={selection.suggest}
                checked={selection.web && !s.webConsumed}
                onChange={e => c.choose(choice, { web: e.target.checked })}
              />{' '}
              {t('允许核实公开软件')}
            </label>
          </>
        )}
        <button
          type="button"
          onClick={() => void c.safely(() => openAssistantSetting({ page: 'web' }))}
        >
          {t('联网设置')}
        </button>
      </fieldset>
      <p>
        {provider} · {t('消息与所选范围的公开信息将发给当前模型服务商。联网另行授权。')}
      </p>
      {pending && (
        <div role="alert">
          {t('入口已改变，请确认范围')} · {describe(pending, t)}{' '}
          <button type="button" onClick={() => c.update({ pending: undefined })}>
            {t('保留原目标')}
          </button>
          <button
            type="button"
            disabled={s.busy}
            onClick={() =>
              c.choose(pending, {
                locked: pending.kind === 'versions' || pending.kind === 'resources',
              })
            }
          >
            {t('切换并停止旧任务')}
          </button>
        </div>
      )}
      {s.options && (
        <fieldset disabled={disabled}>
          <legend>{t('请先选择具体分组')}</legend>
          {s.options.map(o => (
            <button
              type="button"
              key={o.id}
              onClick={() =>
                c.choose({
                  kind: 'background',
                  source: 'launchpad',
                  entryId: crypto.randomUUID(),
                  selectedIds: [],
                  layoutMode: s.optionsMode!,
                  containerId: o.id,
                })
              }
            >
              {o.label}
            </button>
          ))}
        </fieldset>
      )}
      {active && (
        <div className="flex flex-wrap items-center gap-2">
          {t('按回车排队，修改当前任务请点纠正')}
          <button
            type="button"
            disabled={!composer.trim()}
            onClick={() => {
              if (c.steer(composer)) setComposer('')
            }}
          >
            {t('纠正当前任务')}
          </button>
          {'selectedIds' in choice && !!choice.selectedIds.length && (
            <button
              type="button"
              disabled={!composer.trim()}
              onClick={() => {
                if (c.steer(composer, [...choice.selectedIds])) setComposer('')
              }}
            >
              {t('纠正时排除所选对象')}
            </button>
          )}
          <button type="button" onClick={() => c.choose({ kind: 'chat' })}>
            {t('停止并撤权')}
          </button>
          {s.progress}
        </div>
      )}
      {s.error && (
        <p role="alert">
          {s.error === 'wallpaperExpired'
            ? t('旧壁纸授权已失效，请在外观设置中手动恢复。')
            : en
              ? s.error
              : (statusZh[s.error] ?? s.error)}{' '}
          · {t('请重新选择目标或重新生成方案')}
        </p>
      )}
      {s.question && (
        <QuestionCard
          key={s.question.questionId}
          question={s.question}
          english={en}
          answer={c.answer}
        />
      )}
      {web && (
        <WebEvidence
          key={web.request.context.taskId}
          {...web}
          english={en}
          onDraft={decisions => {
            try {
              c.adopt(decisions)
            } catch (e) {
              c.error(e)
            }
          }}
          onRemember={(name, category) => void c.safely(() => c.remember(name, category))}
          onOpenSource={url => {
            if (/^https:\/\//i.test(url)) void openUrl(url).catch(c.error)
          }}
        />
      )}
      {web &&
        s.adopted?.map(({ category, itemIds }) => (
          <p key={category.id}>
            {t('已采纳建议，尚未移动')} · {category.name} ({itemIds.length})
            {!s.lookupOnly &&
              isLayout(choice) &&
              ((choice.layoutMode === 'paged' && itemIds.length > 1) ||
                (choice.layoutMode === 'scroll' && choice.kind === 'all')) && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void c.safely(() => c.applyClassification(category.id))}
                >
                  {t(choice.layoutMode === 'paged' ? '预览建立文件夹' : '预览侧栏分组')}
                </button>
              )}
          </p>
        ))}
      {choice.kind === 'resources' && !choice.selectedIds.length && (
        <p>{t('请在图标库勾选后打开 AI 助手；也可在本机添加入口。')}</p>
      )}
      <ResourceControls
        key={`${selection.generation}:${s.resources?.context.taskId}`}
        c={c}
        en={en}
        disabled={!!(disabled || pending)}
      />
      {s.extra}
      {s.shortcuts && <ShortcutRecovery language={en ? 'en' : 'zh'} live={s.shortcuts} />}
      {s.noChange && <p role="status">{t('无实际变化')}</p>}
      {plan && (
        <PlanCard
          key={`${plan.planId}:${plan.revision}:${s.review}`}
          controller={c}
          plan={plan}
          english={en}
          disabled={!!(active || s.busy || pending || legacy)}
        />
      )}
      {!!s.history.length && (
        <details>
          <summary>{t('方案历史')}</summary>
          <fieldset disabled={disabled}>
            {s.history.map(p => (
              <button type="button" key={p.planId} onClick={() => void c.safely(() => c.reopen(p))}>
                {p.planId.slice(0, 6)} · v{p.revision} · {en ? p.state : statusZh[p.state]}
              </button>
            ))}
          </fieldset>
        </details>
      )}
    </aside>
  )
}
