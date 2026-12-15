import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { Input } from '../ui/input'

interface AiModelListProps {
  models: string[]
  current: string
  onSelect: (model: string) => void
  onRemove?: (model: string) => void
}

export function AiModelList({ models, current, onSelect, onRemove }: AiModelListProps) {
  const [query, setQuery] = useState('')
  const searchable = models.length > 8
  const term = searchable ? query.trim().toLowerCase() : ''
  const visible = term ? models.filter(model => model.toLowerCase().includes(term)) : models
  return (
    <div className="space-y-1">
      {searchable && (
        <Input
          type="search"
          className="h-8 text-xs"
          value={query}
          placeholder={translate('搜索模型')}
          aria-label={translate('搜索模型')}
          onChange={event => setQuery(event.target.value)}
        />
      )}
      <div className="native-scroll-area max-h-[min(11rem,32vh)] overflow-y-auto overscroll-contain">
        {visible.map(model => (
          <div key={model} className="flex items-center gap-1">
            <button
              type="button"
              title={model}
              aria-pressed={current === model}
              onClick={() => onSelect(model)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent aria-pressed:bg-primary/10"
            >
              <span className="min-w-0 flex-1 truncate">{model}</span>
              {current === model && (
                <Check aria-hidden="true" className="accent-foreground size-3.5" />
              )}
            </button>
            {onRemove && (
              <button
                type="button"
                aria-label={translate('移除模型 {model}', { model })}
                onClick={() => onRemove(model)}
                className="grid size-7 shrink-0 place-items-center rounded-button text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </div>
        ))}
        {!visible.length && (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">{translate('没有匹配的模型')}</p>
        )}
      </div>
    </div>
  )
}
