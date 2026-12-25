import { useEffect, useState } from 'react'
import { CliInstallCard } from './CliInstallCard'
import { AiModelField } from './AiModelField'
import { AiModelLimits } from './AiModelLimits'
import { agentSystemPrompt } from '../ai/agentPrompt'
import { resolveModelProfile } from '../../lib/aiModelProfile'
import { useAiModelDiscovery } from './useAiModelDiscovery'
import { ShieldCheck } from 'lucide-react'
import { translate, useI18n } from '@/lib/i18n'
import { createAiOrganizeId } from '@/lib/aiOrganizeSessions'
import { IconCategoryManager } from '@/components/settings/IconCategoryManager'
import {
  AI_COMPATIBLE_PROTOCOLS,
  AI_CUSTOM_PROTOCOLS,
  AI_PROVIDERS,
  AI_EFFORT_LABELS,
  DEFAULT_AI_CONFIG,
  changeAiBaseUrl,
  changeAiProtocol,
  getAiReasoningEfforts,
  getDefaultAiBaseUrl,
  isAiConfigReady,
  loadAiConfig,
  saveAiConfig,
  switchAiProvider,
  withAiReasoning,
  type AiConfig,
} from '@/lib/aiConfigStore'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { textareaBaseClassName } from '@/components/ui/inputStyles'
import { Select } from '@/components/ui/select'
import { SettingCard } from '@/components/ui/setting-components'
import { useToast } from '@/components/ui/toast'
import { WebSettingsView } from './aiWeb/WebSettingsView'
import { UsageView } from './aiUsage/UsageView'
import { testModelConnection } from './aiUsage/ready'
import { action, settingsText } from './aiUsage/messages'
import type { SettingsTarget } from './aiUsage/navigation'

const PROVIDER_LABELS = {
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  deepseek: 'DeepSeek',
  custom: '自定义服务商',
}

const PROTOCOL_LABELS = {
  'chat-completions': 'OpenAI Chat Completions',
  responses: 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
}

const CONNECTION_HINTS = {
  openai:
    '填写 OpenAI 官方地址或兼容网关地址，按服务商支持的协议选择 Responses API 或 Chat Completions。',
  anthropic: 'Anthropic Claude 使用 Messages 流式接口。',
  deepseek:
    '填写 DeepSeek API Key 后可直接使用 deepseek-flash，也可以获取模型或手动输入模型 ID。整理使用 Chat Completions 流式接口。',
  custom:
    '填写服务商提供的接口地址和 API Key，按其文档选择请求协议。AI 整理需要模型支持流式输出和工具调用。',
}

export function AiSettingsPage({
  target,
  onSelect,
}: {
  target: SettingsTarget | null
  onSelect: (target: SettingsTarget) => void
}) {
  const { language } = useI18n()
  const t = settingsText(language === 'en')
  const id = target?.setting.id
  const tab = id === 'ai-usage' || id === 'ai-web' ? id : 'ai-model-connection'
  const [visitedModel, setVisitedModel] = useState(tab === 'ai-model-connection')
  if (!visitedModel && tab === 'ai-model-connection') setVisitedModel(true)
  const [route, setRoute] = useState({ target, revision: 0 })
  if (route.target !== target) setRoute({ target, revision: route.revision + 1 })
  const tabs = {
    'ai-model-connection': t('模型与分类'),
    'ai-usage': t('用量统计'),
    'ai-web': t('联网辅助分类'),
  }
  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-2" aria-label={translate('AI 助手')}>
        {Object.entries(tabs).map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-current={tab === key ? 'page' : undefined}
            className={`${action} aria-[current=page]:bg-accent font-medium`}
            onClick={() => onSelect({ navKey: 'ai', setting: { id: key } })}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === 'ai-usage' ? (
        <div data-setting-id="ai-usage">
          <UsageView key={route.revision} initial={target?.filter} t={t} />
        </div>
      ) : tab === 'ai-web' ? (
        <div data-setting-id="ai-web">
          <WebSettingsView t={t} />
        </div>
      ) : null}
      {(visitedModel || tab === 'ai-model-connection') && (
        <div hidden={tab !== 'ai-model-connection'}>
          <AiSettingsPanel />
        </div>
      )}
    </div>
  )
}

export function AiSettingsPanel() {
  const locale = useI18n()
  const toast = useToast()
  const [config, setConfig] = useState<AiConfig>(DEFAULT_AI_CONFIG)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const updateModels = (selection: Pick<AiConfig, 'model' | 'modelOptions'>) => {
    setConfig(current => withAiReasoning({ ...current, ...selection }))
  }
  const discovery = useAiModelDiscovery(config, updateModels)

  useEffect(() => {
    void (async () => {
      try {
        const saved = await loadAiConfig()
        setConfig(saved)
      } catch (e) {
        console.error('Failed to load AI config:', e)
        toast.error(translate('加载 AI 配置失败：{error}', { error: String(e) }), {
          key: 'settings-ai',
          title: translate('AI 助手'),
        })
      } finally {
        setLoading(false)
      }
    })()
  }, [toast])

  const updateField = <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => {
    setConfig(current => ({ ...current, [key]: value }))
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const next: AiConfig = {
        ...config,
        baseUrl: config.baseUrl.trim(),
        model: config.model.trim(),
        apiKey: config.apiKey.trim(),
        enabled: isAiConfigReady(config),
      }
      setConfig(await saveAiConfig(next))
      toast.success(translate('AI 配置已保存。'), {
        key: 'settings-ai',
        title: translate('AI 助手'),
      })
    } catch (e) {
      toast.error(translate('保存 AI 配置失败：{error}', { error: String(e) }), {
        key: 'settings-ai',
        title: translate('AI 助手'),
      })
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    if (!isAiConfigReady(config)) {
      toast.error(translate('请先填写接口地址、API Key 和模型名称。'), {
        key: 'settings-ai',
        title: translate('AI 助手'),
      })
      return
    }
    setTesting(true)
    try {
      const { runPi } = await import('../ai/piRuntime')
      await testModelConnection(
        runPi,
        createAiOrganizeId('ai-test'),
        config,
        settingsText(locale.language === 'en'),
        toast
      )
      toast.success(translate('连接成功，AI 配置可用。'), {
        key: 'settings-ai',
        title: translate('AI 助手'),
      })
    } catch (e) {
      toast.error(translate('连接失败：{error}', { error: String(e) }), {
        key: 'settings-ai',
        title: translate('AI 助手'),
      })
    } finally {
      setTesting(false)
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">{translate('加载中...')}</p>
  }

  const custom = config.provider === 'custom'
  const protocols = custom ? AI_CUSTOM_PROTOCOLS : AI_COMPATIBLE_PROTOCOLS
  const exampleUrl =
    config.compatibleProtocol === 'anthropic-messages'
      ? 'https://api.example.com'
      : 'https://api.example.com/v1'

  return (
    <div className="space-y-6">
      <div className="max-w-3xl space-y-2">
        <h2 className="text-lg font-semibold">{translate('AI 助手')}</h2>
        <p className="text-sm text-muted-foreground">
          {translate(
            '选择 OpenAI、Anthropic Claude 或 DeepSeek 预设，或通过「自定义服务商」接入其他兼容接口。保存后，在启动台空白处右键选择「AI 整理」。'
          )}
        </p>
      </div>

      <CliInstallCard />
      <SettingCard
        settingId="ai-model-connection"
        label={translate('模型接入配置（预设或自定义）')}
        desc={translate(CONNECTION_HINTS[config.provider])}
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="ai-provider-select" className="text-xs font-medium text-foreground/80">
              {translate('服务商')}
            </label>
            <div data-setting-id="ai-provider-control">
              <Select
                id="ai-provider-select"
                value={config.provider}
                onValueChange={value =>
                  setConfig(current => switchAiProvider(current, value as AiConfig['provider']))
                }
                options={AI_PROVIDERS.map(value => ({
                  value,
                  label: translate(PROVIDER_LABELS[value]),
                }))}
              />
            </div>
          </div>

          <div data-setting-id="ai-endpoint" className="space-y-1.5">
            <label htmlFor="ai-base-url" className="text-xs font-medium text-foreground/80">
              {translate('接口地址（Base URL）')}
            </label>
            <Input
              id="ai-base-url"
              value={config.baseUrl}
              onChange={event => {
                const baseUrl = event.target.value
                setConfig(current => changeAiBaseUrl(current, baseUrl))
              }}
              placeholder={custom ? exampleUrl : getDefaultAiBaseUrl(config.provider)}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
            />
          </div>

          <div data-setting-id="ai-api-key" className="space-y-1.5">
            <label htmlFor="ai-key" className="text-xs font-medium text-foreground/80">
              {translate('API Key')}
            </label>
            <Input
              id="ai-key"
              type="password"
              value={config.apiKey}
              onChange={e => updateField('apiKey', e.target.value)}
              placeholder="sk-..."
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
            />
          </div>

          {custom || config.provider === 'openai' ? (
            <div data-setting-id="ai-protocol" className="space-y-1.5">
              <label
                htmlFor="ai-protocol-select"
                className="text-xs font-medium text-foreground/80"
              >
                {translate('请求协议')}
              </label>
              <Select
                id="ai-protocol-select"
                value={config.compatibleProtocol}
                onValueChange={value =>
                  setConfig(current =>
                    changeAiProtocol(current, value as AiConfig['compatibleProtocol'])
                  )
                }
                options={protocols.map(value => ({
                  value,
                  label: PROTOCOL_LABELS[value],
                }))}
              />
            </div>
          ) : null}

          <div data-setting-id="ai-reasoning-effort" className="space-y-1.5">
            <label className="text-xs font-medium text-foreground/80">
              {translate('思考程度')}
            </label>
            <Select
              value={config.reasoningEffort}
              onValueChange={value =>
                updateField('reasoningEffort', value as AiConfig['reasoningEffort'])
              }
              options={getAiReasoningEfforts(config).map(value => ({
                value,
                label: translate(AI_EFFORT_LABELS[value]),
              }))}
            />
            <p className="text-xs leading-5 text-muted-foreground">
              {translate('仅在模型支持思考能力时启用；接口不支持会返回明确错误。')}
            </p>
          </div>

          <AiModelField
            config={config}
            disabled={saving || testing}
            onChange={updateModels}
            {...discovery}
          />

          <AiModelLimits
            config={config}
            onChange={patch => setConfig(current => ({ ...current, ...patch }))}
          />
          <div data-setting-id="ai-custom-prompt" className="space-y-1.5">
            <label className="text-xs font-medium text-foreground/80">
              {translate('自定义分类提示词（可选）')}
            </label>
            <textarea
              value={config.customPrompt}
              onChange={e => updateField('customPrompt', e.target.value)}
              placeholder={translate('例如：把所有游戏单独归到「游戏」文件夹。')}
              rows={3}
              className={textareaBaseClassName}
            />
            <details className="text-xs leading-5 text-muted-foreground">
              <summary className="w-fit cursor-pointer font-medium hover:text-foreground">
                {translate('查看系统提示词')}
              </summary>
              <p className="mt-1">
                {translate('包含当前模型的内置规则和自定义提示词。编辑草稿时会追加本轮任务说明。')}
              </p>
              <pre className="mt-2 max-h-64 select-text overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-sans text-foreground">
                {agentSystemPrompt(resolveModelProfile(config).contextWindow, config.customPrompt)}
              </pre>
            </details>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => void handleSave()}
              disabled={saving || testing || discovery.fetching}
            >
              {saving ? translate('保存中...') : translate('保存配置')}
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleTest()}
              disabled={saving || testing || discovery.fetching}
            >
              {testing ? translate('测试中...') : translate('测试连接')}
            </Button>
          </div>
        </div>
      </SettingCard>

      <SettingCard
        settingId="ai-category-knowledge"
        label={translate('图标分类知识库')}
        desc={translate(
          '整理图标时 AI 会参考这些「应用 → 分类」对应关系。内置条目可直接修改分类或删除（可恢复），与内置表同名的自定义条目优先生效；与提示词相互独立、即改即存。'
        )}
      >
        <IconCategoryManager />
      </SettingCard>

      <div className="rounded-card border border-amber-500/30 bg-amber-500/8 p-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">{translate('安全提示')}</p>
            <p className="text-xs leading-5 text-muted-foreground">
              {translate(
                'API Key 以明文保存在本地配置文件中。整理时可向模型发送图标名称、位置、分组和整理偏好，不发送完整文件路径。'
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
