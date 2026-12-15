import { ListRestart, Loader2, Plus } from 'lucide-react'
import type { AiConfig } from '@/lib/aiConfigStore'
import { translate } from '@/lib/i18n'
import { AiModelList } from '../ai/AiModelList'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

type Selection = Pick<AiConfig, 'model' | 'modelOptions'>

interface AiModelFieldProps {
  config: AiConfig
  disabled: boolean
  onChange: (selection: Selection) => void
  fetching: boolean
  message: string
  fetchModels: () => void
}

export function AiModelField({
  config,
  disabled,
  onChange,
  fetching,
  message,
  fetchModels,
}: AiModelFieldProps) {
  const { model, modelOptions } = config
  const current = model.trim()
  const canAdd = current && !modelOptions.includes(current)
  const add = () => {
    if (canAdd) onChange({ model: current, modelOptions: [current, ...modelOptions] })
  }
  const remove = (id: string) => {
    const remaining = modelOptions.filter(option => option !== id)
    onChange({ model: current === id ? (remaining[0] ?? '') : model, modelOptions: remaining })
  }
  return (
    <fieldset
      data-setting-id="ai-model"
      disabled={disabled || fetching}
      className="min-w-0 space-y-2"
    >
      <label htmlFor="ai-model-name" className="text-xs font-medium text-foreground/80">
        {translate('模型名称')}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id="ai-model-name"
          value={model}
          onChange={event => onChange({ model: event.target.value, modelOptions })}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) add()
          }}
          placeholder={translate('输入模型 ID')}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
        />
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="shrink-0"
          disabled={!canAdd}
          aria-label={translate('添加模型')}
          title={translate('添加模型')}
          onClick={add}
        >
          <Plus />
        </Button>
        <Button type="button" variant="outline" onClick={fetchModels}>
          {fetching ? <Loader2 className="animate-spin" /> : <ListRestart />}
          {translate(fetching ? '获取中…' : '获取模型')}
        </Button>
      </div>
      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {modelOptions.length > 0 && (
        <div className="rounded-field border border-border p-1.5">
          <AiModelList
            models={modelOptions}
            current={current}
            onSelect={model => onChange({ model, modelOptions })}
            onRemove={remove}
          />
        </div>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        {translate('选择默认模型，或输入模型 ID 后点 + 添加。保存配置后可在 AI 对话中切换。')}
      </p>
    </fieldset>
  )
}
