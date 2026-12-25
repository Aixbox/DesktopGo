import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { translate } from '@/lib/i18n'
import { isAiConfigReady, loadAiConfig } from '@/lib/aiConfigStore'
import {
  createAiOrganizeSession,
  type AiOrganizeMessage,
  type AiOrganizeSession,
  type AiOrganizeSnapshot,
} from '@/lib/aiOrganizeSessions'
import type { AiOrganizePhase } from './aiOrganizePanelModel'
import { createAiReplyStream, emptyReply } from './aiReplyStream'
import { listenPi, runPi } from './piRuntime'
import { beginSessionRun, draftSnapshot, forkBefore, toLayoutDraft } from './aiSessionRun'
import type { AgentUsage } from './agentContext'
import type { LayoutDraft } from './draftLayout'

interface Params {
  canWrite: () => boolean
  runAssistant?: import('./conversation/run').RunAssistant
  open: boolean
  frequent: string[]
  phase: AiOrganizePhase
  sessionsRef: MutableRefObject<AiOrganizeSession[]>
  activeSessionIdRef: MutableRefObject<string | null>
  activeSnapshotIdRef: MutableRefObject<string | null>
  commitSession: (session: AiOrganizeSession) => Promise<void>
  activateSnapshot: (session: AiOrganizeSession, snapshot?: AiOrganizeSnapshot) => void
  setPhase: (phase: AiOrganizePhase) => void
  setEditingSnapshotId: (id: string | null) => void
  setError: (error: string | null) => void
  error: string | null
}

interface RunningTask {
  id: string
  controller: AbortController
  started: number
  usage?: AgentUsage
}

function title(phase: AiOrganizePhase, error: string | null, active: string) {
  if (phase === 'applying') return translate('正在应用整理结果')
  if (phase === 'loading')
    return translate(active === 'reasoning' ? '模型正在深度思考' : '正在回复')
  if (error) return translate('请求失败')
  return phase === 'preview' ? translate('请求成功') : translate('等待开始')
}

export function useAiOrganizeExecution(params: Params) {
  const {
    open,
    canWrite,
    runAssistant,
    frequent,
    phase,
    error,
    sessionsRef,
    activeSessionIdRef,
    activeSnapshotIdRef,
    setPhase,
    setEditingSnapshotId,
    setError,
    commitSession,
    activateSnapshot,
  } = params
  const [reply, setReply] = useState(emptyReply)
  const [stream] = useState(() => createAiReplyStream(setReply))
  const [usage, setUsage] = useState<AgentUsage>()
  const [elapsedMs, setElapsedMs] = useState(0)
  const activeRef = useRef<RunningTask | null>(null)
  const resetExecution = useCallback(() => {
    stream.reset()
    setUsage(undefined)
    setElapsedMs(0)
  }, [stream])
  const stopRun = useCallback(
    () => activeRef.current?.controller.abort(new Error('已停止生成。')),
    []
  )
  useEffect(() => {
    if (!open) return
    const dispose = listenPi(event => {
      const task = activeRef.current
      if (task?.id !== event.runId) return
      if (event.usage) {
        task.usage = event.usage
        setUsage(event.usage)
      }
      stream.push(event)
    })
    return () => {
      dispose()
      stopRun()
      activeRef.current = null
      stream.finish()
    }
  }, [open, stopRun, stream])
  useEffect(() => {
    if (phase !== 'loading') return
    const timer = window.setInterval(() => {
      if (activeRef.current) setElapsedMs(Date.now() - activeRef.current.started)
    }, 500)
    return () => window.clearInterval(timer)
  }, [phase])

  const run = useCallback(
    async (
      instruction: string,
      edit = false,
      branch?: AiOrganizeSession,
      resume?: AiOrganizeSnapshot,
      selection?: import('./conversation/scope').Selection
    ) => {
      if (activeRef.current || !instruction.trim() || canWrite?.() === false) return false
      const session =
        branch ??
        sessionsRef.current.find(s => s.id === activeSessionIdRef.current) ??
        createAiOrganizeSession()
      const baseId = resume?.id ?? (branch ? branch.activeSnapshotId : activeSnapshotIdRef.current)
      const base = resume ?? session.snapshots.find(s => s.id === baseId)
      const execution = beginSessionRun(session, instruction, edit, base?.id)
      // Manual edits can arrive from the launchpad while the model is working.
      const latestPlans = () => sessionsRef.current.find(item => item.id === session.id)?.snapshots
      const task: RunningTask = {
        id: execution.runId,
        controller: new AbortController(),
        started: Date.now(),
      }
      activeRef.current = task
      const signal = task.controller.signal
      let snapshot: AiOrganizeSnapshot | undefined
      const checkpoint = async (draft: LayoutDraft) => {
        if (activeRef.current !== task) return
        snapshot = draftSnapshot(draft, task.id, instruction)
        await commitSession(
          execution.update(
            {
              ...stream.snapshot(),
              status: 'running',
              content: stream.answer() || translate('已保存草稿，输入 /retry 可继续。'),
            },
            snapshot,
            task.usage,
            latestPlans()
          )
        )
      }
      resetExecution()
      setError(null)
      setPhase('loading')
      let content = ''
      let contextMessages: AiOrganizeMessage['contextMessages']
      let warning: string | undefined
      try {
        await commitSession(execution.running)
        const config = await loadAiConfig()
        signal.throwIfAborted()
        if (!isAiConfigReady(config))
          throw new Error(translate('AI 配置不完整，请先到设置页填写接口地址、密钥和模型。'))
        const result = await (runAssistant ?? runPi)(
          {
            config,
            frequent,
            sessionId: session.id,
            summary: execution.running.summary,
            onCompactHistory: execution.onCompactHistory,
            requestId: task.id,
            messages: execution.messages,
            requireGroups: edit,
            snapshotId: branch ? undefined : base?.id,
            draft: toLayoutDraft(base),
            checkpoint,
          },
          task.controller,
          selection
        )
        content = result.content
        contextMessages = result.contextMessages
        warning = result.warning
        if (result.draft) snapshot = draftSnapshot(result.draft, task.id, instruction)
      } catch (caught) {
        warning = caught instanceof Error ? caught.message : String(caught)
      }
      if (activeRef.current !== task) return false
      const status = warning
        ? snapshot || signal.aborted || stream.answer()
          ? 'interrupted'
          : 'failed'
        : 'success'
      const finished = execution.update(
        {
          ...stream.finish(),
          status,
          contextMessages: status === 'success' ? contextMessages : undefined,
          content:
            content ||
            stream.answer() ||
            (signal.aborted
              ? translate('已停止生成。')
              : translate('这次回复失败了，可以稍后重试。')),
          error: warning === '已停止生成。' && !content && !stream.answer() ? undefined : warning,
          responseMs: Date.now() - task.started,
        },
        snapshot,
        task.usage,
        latestPlans()
      )
      // Publish the selection with the finished message. The session store
      // serializes writes, so disk I/O need not delay opening the preview.
      const saved = commitSession(finished)
      activeRef.current = null
      if (signal.aborted && baseId && !activeSnapshotIdRef.current && !branch && !resume) {
        setPhase('idle')
      } else if (snapshot || branch || resume) {
        activateSnapshot(finished, snapshot ?? base)
        setEditingSnapshotId(edit && snapshot ? snapshot.id : null)
      } else setPhase(activeSnapshotIdRef.current ? 'preview' : 'idle')
      if (warning && !snapshot && !signal.aborted) setError(warning)
      await saved
      return !warning
    },
    [
      sessionsRef,
      canWrite,
      runAssistant,
      frequent,
      activeSessionIdRef,
      activeSnapshotIdRef,
      commitSession,
      resetExecution,
      setError,
      setPhase,
      stream,
      activateSnapshot,
      setEditingSnapshotId,
    ]
  )

  const regenerateMessage = useCallback(
    async (message: AiOrganizeMessage) => {
      const session = sessionsRef.current.find(s => s.id === activeSessionIdRef.current)
      if (!session || phase === 'applying' || activeRef.current || canWrite?.() === false)
        return false
      const index = session.messages.findIndex(m => m.id === message.id)
      const prompt = session.messages[index - 1]
      if (prompt?.role !== 'user') return false
      const interrupted = message.status === 'interrupted' || message.status === 'failed'
      const branch =
        interrupted && index === session.messages.length - 1
          ? undefined
          : forkBefore(session, message.id)
      const baseId = interrupted
        ? (message.snapshotId ?? message.baseSnapshotId)
        : message.baseSnapshotId
      const base = session.snapshots.find(s => s.id === baseId)
      if (branch) branch.activeSnapshotId = base?.id
      const instruction =
        interrupted && message.snapshotId
          ? `${prompt.content}\n请从上次已验证的草稿继续，先检查已有结果，不重复执行已完成的修改。`
          : prompt.content
      return run(instruction, message.edit ?? false, branch, base)
    },
    [sessionsRef, activeSessionIdRef, phase, run, canWrite]
  )

  return {
    reply,
    elapsedMs,
    usage,
    resetExecution,
    run,
    regenerateMessage,
    stopRun,
    statusTitle: title(phase, error, reply.active),
  }
}
