import { useEffect, useRef, useState } from 'react'
import {
  createWebSettings,
  type Budget,
  type Policy,
  type WebSettings,
} from '../../ai/web/settings'
import { useToast } from '../../ui/toast'
import { UsageInitializationError, withConnectionUsage } from '../aiUsage/ready'
import { action, card, control, type Label, type Text } from '../aiUsage/messages'

const modes = { off: '关闭', ask: '每次询问', 'public-auto': '允许自动查询公开应用' } as const
const limits: [keyof Budget, Label, number, number][] = [
  ['maxProducts', '每批产品数', 1, 100],
  ['requestsPerProduct', '每个产品请求数', 1, 1],
  ['numResults', '结果数', 1, 10],
  ['concurrency', '并发数', 1, 2],
  ['timeoutMs', '超时（毫秒）', 100, 30000],
  ['ttlMs', '缓存天数', 0, 30],
]
const example = 'DBeaver 软件用途'
type Info = Awaited<ReturnType<WebSettings['status']>>

export function WebSettingsView({ t }: { t: Text }) {
  const toast = useToast()
  const [web] = useState(() => createWebSettings())
  const [info, setInfo] = useState<Info>()
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState<Label>()
  const [confirm, setConfirm] = useState<'test' | 'cache'>()
  const [testing, setTesting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    let generation = 0
    function update() {
      const current = ++generation
      // Revocation is synchronous. Never wait for the component probe to display it.
      const config = web.config()
      setInfo(previous => previous && { ...previous, ...config })
      pending.current?.abort()
      setConfirm(undefined)
      void web.status().then(next => {
        if (current === generation) setInfo(next)
      })
    }
    update()
    const unsubscribe = web.subscribe(update)
    return () => {
      generation++
      unsubscribe()
      pending.current?.abort()
    }
  }, [web, refresh])
  if (!info) return <p role="status">{t('加载中…')}</p>
  const { mode, budget, version, available } = info
  function configure(mode: Policy, budget: Budget) {
    try {
      web.configure(mode, budget, version)
      setNotice('已保存')
    } catch {
      setNotice('操作失败，请刷新后重试。')
      setRefresh(v => v + 1)
    }
  }
  async function test() {
    if (pending.current || confirm !== 'test') return
    setConfirm(undefined)
    const controller = new AbortController()
    pending.current = controller
    setTesting(true)
    setNotice(undefined)
    try {
      const ok = await withConnectionUsage(
        sink => web.testConnection({ version, keywords: example }, controller.signal, sink),
        t,
        toast
      )
      setNotice(ok && !controller.signal.aborted ? '连接成功' : '连接失败或已停止')
    } catch (error) {
      setNotice(
        error instanceof UsageInitializationError ? '用量初始化失败，请重试。' : '连接失败或已停止'
      )
    } finally {
      pending.current = null
      setTesting(false)
    }
  }
  function clearCache() {
    if (confirm !== 'cache') return
    try {
      web.clearCache()
      setNotice('已清除检索缓存')
    } catch {
      setNotice('操作失败，请刷新后重试。')
    }
    setConfirm(undefined)
  }
  return (
    <section className="space-y-4 text-sm">
      <h2 className="text-lg font-semibold">{t('联网辅助分类')}</h2>
      <div className={card}>
        <h3 className="font-semibold">
          {t('接收方')}: {info.provider}
        </h3>
        <p>
          {t(info.verified ? '组件已验证' : '组件不可用或未验证')} ·{' '}
          {t(info.keyConfigured ? '密钥已配置' : '未配置密钥')}{' '}
          {!info.keyConfigured && '(DESKTOPGO_EXA_API_KEY)'}
        </p>
        {!available && <p>{t('不可用时仍可使用本地分类。')}</p>}
        <p>
          {t(
            '搜索独立于聊天模型，可能产生费用。仅发送公开产品名、必要的公开厂商名和固定用途关键词，不发送路径、聊天或图标清单。'
          )}
        </p>
        <p>
          {t(
            '可在对话中跳过或停止。关闭后停止后续搜索，不撤回已发送的查询，也不会让云端模型离线。'
          )}
        </p>
        <label>
          {t('授权模式')}
          <select
            className={`${control} ml-2`}
            value={mode}
            onChange={e => configure(e.target.value as Policy, budget)}
          >
            {Object.entries(modes).map(([key, label]) => (
              <option key={key} value={key}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            className={action}
            type="button"
            onClick={() => {
              setNotice(undefined)
              setRefresh(v => v + 1)
            }}
          >
            {t('刷新')}
          </button>
          {testing ? (
            <button className={action} type="button" onClick={() => pending.current?.abort()}>
              {t('停止')}
            </button>
          ) : (
            <button
              className={action}
              type="button"
              disabled={mode === 'off' || !available}
              onClick={() => setConfirm('test')}
            >
              {t('测试连接')}
            </button>
          )}
          <button
            className={action}
            type="button"
            disabled={testing}
            onClick={() => setConfirm('cache')}
          >
            {t('清除检索缓存')}
          </button>
        </div>
        {confirm && (
          <div className="space-y-2" role="alert">
            <p>
              {confirm === 'test'
                ? `${t('仅发送一次固定示例，可能产生费用')} · ${info.provider}: ${example}`
                : t('仅删除检索缓存，保留分类规则、授权和用量统计。')}
            </p>
            <button className={action} type="button" onClick={() => setConfirm(undefined)}>
              {t('取消')}
            </button>
            <button
              className={`${action} ml-2`}
              type="button"
              onClick={confirm === 'test' ? test : clearCache}
            >
              {t(confirm === 'test' ? '确认发送' : '确认清除')}
            </button>
          </div>
        )}
        {notice && <p role="status">{t(notice)}</p>}
      </div>
      <form
        key={version}
        className={card}
        onSubmit={event => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const next = { ...budget }
          for (const [key] of limits)
            next[key] = Number(fields.get(key)) * (key === 'ttlMs' ? 86400000 : 1)
          configure(mode, next)
        }}
      >
        <h3 className="font-semibold">{t('检索预算')}</h3>
        <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
          {limits.map(([key, label, min, max]) => (
            <label key={key}>
              {t(label)}
              <input
                className={`${control} block w-full`}
                type="number"
                required
                name={key}
                min={min}
                max={max}
                readOnly={min === max}
                defaultValue={budget[key] / (key === 'ttlMs' ? 86400000 : 1)}
              />
            </label>
          ))}
        </div>
        <button className={action}>{t('保存预算')}</button>
      </form>
    </section>
  )
}
