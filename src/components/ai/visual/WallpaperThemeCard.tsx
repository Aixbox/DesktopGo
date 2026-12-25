import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { useI18n } from '../../../lib/i18n/context'
import { visualMessages } from './messages'
import type { LocalReview, VisualCandidate, WallpaperReview } from './review'
import type { ThemeSuggestion } from './palette'

type Phase =
  | 'off'
  | 'loading'
  | 'unavailable'
  | 'stale'
  | 'local'
  | 'denied'
  | 'sending'
  | 'revoked'
  | 'failed'
  | 'vision'
type Props = {
  review: WallpaperReview
  onPreview: (candidate: VisualCandidate) => void
  onEvent?: (event: { revision: number; phase: Phase }) => void
}

export function WallpaperThemeCard({ review, onPreview, onEvent }: Props) {
  const { language } = useI18n()
  const t = (text: keyof typeof visualMessages) => (language === 'zh' ? text : visualMessages[text])
  const [phase, setPhase] = useState<Phase>('off')
  const [local, setLocal] = useState<LocalReview>()
  const [suggestion, setSuggestion] = useState<ThemeSuggestion>()
  const active = useRef<AbortController | null>(null)
  const { recipient, revision } = review
  function transition(next: Phase) {
    setPhase(next)
    onEvent?.({ revision, phase: next })
  }
  useLayoutEffect(() => {
    const reset = () => {
      active.current?.abort()
      active.current = null
      setLocal(undefined)
      setSuggestion(undefined)
      setPhase(review.valid() ? 'off' : 'stale')
    }
    reset()
    review.signal.addEventListener('abort', reset)
    return () => {
      review.signal.removeEventListener('abort', reset)
      active.current?.abort()
      active.current = null
    }
  }, [review])
  async function toggle() {
    if (active.current) {
      active.current.abort()
      active.current = null
      setLocal(undefined)
      setSuggestion(undefined)
      transition('off')
      return
    }
    const run = new AbortController()
    active.current = run
    transition('loading')
    const result = await review.analyze(run.signal)
    if (run.signal.aborted) return
    if (!review.valid()) return transition('stale')
    setLocal(result ?? undefined)
    setSuggestion(result?.local)
    transition(result ? 'local' : 'unavailable')
  }
  async function confirm() {
    const run = active.current
    if (!run || !local || phase !== 'local') return
    transition('sending')
    const next = await local.confirmOnce()
    if (run.signal.aborted || local.revoked()) return
    if (!review.valid()) return transition('stale')
    if (next) setSuggestion(next)
    transition(next ? 'vision' : 'failed')
  }
  function decline() {
    local?.revoke()
    transition(phase === 'sending' ? 'revoked' : 'denied')
  }
  const metrics = suggestion?.metrics
  const values = suggestion?.values
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm text-card-foreground">
      <div className="flex items-center gap-2 font-medium">
        <Checkbox
          ariaLabel={t('本次分析所选壁纸')}
          checked={phase !== 'off' && phase !== 'stale'}
          onToggle={toggle}
          disabled={phase === 'stale'}
        />
        {t('本次分析所选壁纸')}
      </div>
      <p className="text-xs text-muted-foreground">
        {t('仅在本机估算亮度、主色与文字对比度。默认关闭，不会更改设置。')}
      </p>
      <div role="status">
        {phase === 'loading' && t('正在本机分析…')}
        {phase === 'stale' && t('对象或权限已变化，请重新选择。')}
        {phase === 'unavailable' && t('无法分析，请重新选择已保存的不透明壁纸。')}
        {phase === 'denied' && t('已拒绝，未发送图片。')}
        {phase === 'revoked' && t('已停止，保留本机结果。已发送的内容无法收回。')}
        {phase === 'failed' && t('未获得有效配色，保留本机结果。')}
      </div>
      {local && suggestion && values && metrics && phase !== 'stale' && (
        <>
          <canvas
            ref={node => {
              if (node) local.preview(node)
            }}
            className="max-h-24 max-w-full rounded-md"
            aria-label={t('本次分析所选壁纸')}
          />
          <div className="space-y-1 text-xs">
            <p>
              {t('本机分析')} · {t('相对亮度')} {(metrics.brightness * 100).toFixed(1)}% ·{' '}
              {t('主色')} {metrics.dominant}
            </p>
            <p>
              {t('深色主题 · 白字')} {metrics.whiteOnDark.toFixed(2)}:1 · {t('浅色主题 · 深字')}{' '}
              {metrics.blackOnLight.toFixed(2)}:1
            </p>
            <p className="text-muted-foreground">
              {t('按当前蒙版估算低对比区域（第 10 百分位），未模拟模糊与裁剪。')}
            </p>
            {suggestion.lowContrast && <p>{t('对比度偏低，请在预览中增加蒙版浓度。')}</p>}
          </div>
          <p>
            {t('建议')} ·{' '}
            {values.themeMode === 'dark' ? t('深色主题 · 白字') : t('浅色主题 · 深字')}
          </p>
          <p>
            {suggestion.source === 'vision' ? t('视觉模型配色') : t('本机配色')}{' '}
            <span
              className="rounded px-2 py-1"
              style={{
                backgroundColor: values.themeAccentColor,
                color: values.selectedForegroundTone === 'white' ? '#fff' : '#111827',
              }}
            >
              {values.themeAccentColor} ·{' '}
              {values.selectedForegroundTone === 'white' ? t('控件白字') : t('控件深字')}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            {t('优先选择文字对比度较高的主题，并调整强调色以使控件文字对比度至少达到 4.5:1。')}
          </p>
          {!recipient && <p>{t('当前模型未启用或未确认支持图片，仅使用本机结果。')}</p>}
          {recipient && (phase === 'local' || phase === 'sending') && (
            <div className="space-y-2 rounded-lg bg-muted p-3 text-xs">
              <p>{t('可选：请视觉模型另配强调色')}</p>
              <p className="break-all">
                {t('接收方')} · {recipient.origin} · {recipient.model}
              </p>
              <p>
                {t(
                  '仅发送上方所选壁纸的整图缩略图（JPEG，最长边 256 像素）和配色请求，不含路径、原图或聊天记录。可能产生费用。已发送的内容无法收回。'
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={decline}>
                  {phase === 'sending' ? t('撤销授权并停止') : t('不发送')}
                </Button>
                {phase === 'local' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={event => {
                      if (event.isTrusted) void confirm()
                    }}
                  >
                    {t('仅本次允许发送')}
                  </Button>
                )}
              </div>
            </div>
          )}
          {Object.keys(suggestion.after).length ? (
            <Button
              type="button"
              size="sm"
              disabled={phase === 'sending'}
              onClick={() =>
                review.valid() ? onPreview({ revision, suggestion }) : transition('stale')
              }
            >
              {t('预览设置差异')}
            </Button>
          ) : (
            <p>{t('已与当前设置一致')}</p>
          )}
        </>
      )}
    </section>
  )
}
