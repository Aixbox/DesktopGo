import type { AiConfig } from '../../lib/aiConfigStore'
import { resolveModelProfile } from '../../lib/aiModelProfile'
import { translate } from '@/lib/i18n'
import { Input } from '../ui/input'
import { Select } from '../ui/select'

export function AiModelLimits({
  config,
  onChange,
}: {
  config: AiConfig
  onChange: (patch: Partial<AiConfig>) => void
}) {
  const id = config.model.trim()
  const manual = config.limits[id]
  const auto = resolveModelProfile({ ...config, limits: {} })
  const fields = [
    ['contextWindow', translate('上下文窗口'), 1024],
    ['maxTokens', translate('最大输出'), 16],
  ] as const
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        {fields.map(([field, label, min]) => (
          <label key={field} className="space-y-1.5 text-xs font-medium">
            <span>{label} · Token</span>
            <Input
              disabled={!id}
              type="number"
              min={min}
              max={10000000}
              step={1}
              placeholder={`${translate('自动')} · ${auto[field].toLocaleString()}`}
              value={manual?.[field] ?? ''}
              onChange={e =>
                onChange({
                  limits: {
                    ...config.limits,
                    [id]: {
                      ...manual,
                      [field]: e.target.value ? Number(e.target.value) : undefined,
                    },
                  },
                })
              }
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {translate('留空使用服务商或模型目录的上限。未知模型按 8,192 Token 估算。')}
      </p>
      <label className="block text-xs font-medium">{translate('提示词缓存')}</label>
      <Select
        value={config.cacheRetention}
        options={[
          { value: 'short', label: translate('短期缓存（推荐）') },
          { value: 'long', label: translate('延长缓存（服务商支持时）') },
          { value: 'none', label: translate('不发送缓存提示') },
        ]}
        onValueChange={value => onChange({ cacheRetention: value as AiConfig['cacheRetention'] })}
      />
    </div>
  )
}
