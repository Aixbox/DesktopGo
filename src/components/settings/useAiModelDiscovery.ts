import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { mergeAiModels, type AiConfig, type DiscoveredModel } from '@/lib/aiConfigStore'
import { aiGatewayBaseUrl, resolveAiTransport } from '@/lib/aiModelProfile'
import { translate } from '@/lib/i18n'

export function useAiModelDiscovery(
  config: AiConfig,
  onChange: (selection: Pick<AiConfig, 'model' | 'modelOptions'>) => void
) {
  const { provider, compatibleProtocol, baseUrl, apiKey } = config
  const source = useMemo(() => {
    const { modelProvider } = resolveAiTransport({ provider, compatibleProtocol })
    return { provider: modelProvider, baseUrl: aiGatewayBaseUrl(baseUrl), apiKey: apiKey.trim() }
  }, [provider, compatibleProtocol, baseUrl, apiKey])
  const [status, setStatus] = useState<{ source: typeof source; message?: string }>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    return () => controller.abort()
  }, [source])

  const fetchModels = async () => {
    if (!source.baseUrl || !source.apiKey) {
      setStatus({ source, message: translate('请先填写接口地址和 API Key。') })
      return
    }
    const signal = pending.current?.signal
    setStatus({ source })
    try {
      const models = await invoke<Array<string | DiscoveredModel>>('list_ai_models', source)
      if (signal?.aborted) return
      const next = mergeAiModels(config, models)
      if (next) onChange(next)
      const message = next
        ? translate('已获取 {count} 个模型。', { count: models.length })
        : translate('服务商没有返回模型，可手动添加。')
      setStatus({ source, message })
    } catch (error) {
      if (signal?.aborted) return
      const message = translate('无法获取模型，可手动添加。{error}', { error: String(error) })
      setStatus({ source, message })
    }
  }
  return {
    fetching: status?.source === source && status.message === undefined,
    message: status?.source === source ? (status.message ?? '') : '',
    fetchModels,
  }
}
