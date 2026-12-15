import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useReducedMotion } from 'framer-motion'
import { Bot } from 'lucide-react'
import { WindowTitlebar } from '../ui/WindowTitlebar'
import { NativeScrollArea } from '@/components/ui/native-scroll-area'
import { translate } from '@/lib/i18n'
import { useToast } from '@/components/ui/toast'
import type { AiGroup } from '@/lib/aiOrganize'
import {
  createAiOrganizeId,
  createAiOrganizeSession,
  loadAiOrganizeSessions,
  saveAiOrganizeSessions,
  upsertAiOrganizeSession,
  type AiOrganizeSession,
  type AiOrganizeSnapshot,
} from '@/lib/aiOrganizeSessions'
import { AiOrganizeComposer } from './AiOrganizeComposer'
import { AiOrganizePanelHeaderActions } from './AiOrganizePanelHeaderActions'
import { AiOrganizeHistoryMenu } from './AiOrganizeHistoryMenu'
import { AiMarkdown } from './AiMarkdown'
import { AiMessageActions } from './AiMessageActions'
import { AiScrollToBottomButton } from './AiScrollToBottomButton'
import { ChatAgentTrace } from '@/components/chat/ChatAgentTrace'
import { ChatLoaderDots } from '@/components/chat/ChatLoader'
import { ChatMessageAssistant, ChatMessageUser } from '@/components/chat/ChatMessage'
import { AiOrganizeMessagePreview } from './AiOrganizeMessagePreview'
import { AiOrganizeSuggestions } from './AiOrganizeSuggestions'
import {
  getComposerCommandLabel,
  isNearScrollBottom,
  summarizeGroups,
  toAiGroups,
  toEditableGroups,
  type AiComposerCommand as ComposerCommand,
  type AiOrganizePhase as Phase,
  type EditableAiGroup as EditableGroup,
  type QueuedAiPrompt as QueuedPrompt,
} from './aiOrganizePanelModel'
import { useAiOrganizeExecution } from './useAiOrganizeExecution'
import { useAiOrganizeConfig } from './useAiOrganizeConfig'
import { useAiOrganizeMenuDismiss } from './useAiOrganizeMenuDismiss'
import { useQueuedPrompts } from './useQueuedPrompts'
import type { AiOrganizePanelHandle, AiOrganizePanelProps } from './aiOrganizePanelTypes'
import { useAiOrganizeRunState } from './useAiOrganizeRunState'
import { useAiIconNameResolver } from './useAiIconNameResolver'
import { resolveAiOrganizeComposerKeyAction } from './aiOrganizePanelInteraction'

export type { AiOrganizePanelHandle } from './aiOrganizePanelTypes'
export type { AiOrganizePanelRunState } from './useAiOrganizeRunState'

export const AiOrganizePanel = forwardRef<AiOrganizePanelHandle, AiOrganizePanelProps>(
  function AiOrganizePanel(
    { frame, open = true, visible = open, icons, customNames, onRunStateChange, onApplied },
    ref
  ) {
    const toast = useToast()
    const prefersReducedMotion = useReducedMotion()
    const [phase, setPhase] = useState<Phase>('idle')
    const [error, setError] = useState<string | null>(null)
    const [notConfigured, setNotConfigured] = useState(false)
    const [groups, setGroups] = useState<EditableGroup[]>([])
    const [websiteAdditions, setWebsiteAdditions] = useState<
      AiOrganizeSnapshot['websiteAdditions']
    >([])
    const [runId, setRunId] = useState<string | null>(null)
    const [sessions, setSessions] = useState<AiOrganizeSession[]>([])
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
    const [activeSnapshotId, setActiveSnapshotId] = useState<string | null>(null)
    const [editingSnapshotId, setEditingSnapshotId] = useState<string | null>(null)
    const [composerValue, setComposerValue] = useState('')
    const [composerCommand, setComposerCommand] = useState<ComposerCommand | null>(null)
    const [sessionsLoaded, setSessionsLoaded] = useState(false)
    const [sessionSaveError, setSessionSaveError] = useState<string | null>(null)
    const [historyExpanded, setHistoryExpanded] = useState(false)
    const [presetsExpanded, setPresetsExpanded] = useState(false)
    const [showScrollToBottom, setShowScrollToBottom] = useState(false)
    const sessionsRef = useRef<AiOrganizeSession[]>([])
    const groupsRef = useRef<EditableGroup[]>([])
    const activeSessionIdRef = useRef<string | null>(null)
    const activeSnapshotIdRef = useRef<string | null>(null)
    const shouldStickToBottomRef = useRef(true)
    const transcriptRef = useRef<HTMLDivElement | null>(null)
    const composerRef = useRef<HTMLTextAreaElement | null>(null)
    const historyButtonRef = useRef<HTMLButtonElement | null>(null)
    const historyMenuRef = useRef<HTMLDivElement | null>(null)
    const presetsButtonRef = useRef<HTMLButtonElement | null>(null)
    const presetsMenuRef = useRef<HTMLDivElement | null>(null)

    const { aiConfig, updateAiConfig } = useAiOrganizeConfig(open)

    useAiOrganizeMenuDismiss({
      historyExpanded,
      presetsExpanded,
      historyButtonRef,
      historyMenuRef,
      presetsButtonRef,
      presetsMenuRef,
      setHistoryExpanded,
      setPresetsExpanded,
    })

    const { iconByKey, resolveIconName } = useAiIconNameResolver(icons, customNames)

    const activeSession = useMemo(
      () => sessions.find(session => session.id === activeSessionId) ?? null,
      [activeSessionId, sessions]
    )

    const activeSnapshots = activeSession?.snapshots ?? []
    const isBusy = phase === 'loading' || phase === 'applying'

    useEffect(() => {
      sessionsRef.current = sessions
    }, [sessions])

    useEffect(() => {
      activeSessionIdRef.current = activeSessionId
    }, [activeSessionId])

    useEffect(() => {
      activeSnapshotIdRef.current = activeSnapshotId
    }, [activeSnapshotId])

    const scrollTranscriptToBottom = useCallback((behavior: 'auto' | 'smooth' = 'smooth') => {
      const transcript = transcriptRef.current
      if (!transcript) return
      shouldStickToBottomRef.current = true
      transcript.scrollTo({ top: transcript.scrollHeight, behavior })
      setShowScrollToBottom(false)
    }, [])

    const handleTranscriptScroll = useCallback(() => {
      const transcript = transcriptRef.current
      if (!transcript) return
      const isAtBottom = isNearScrollBottom(transcript)
      shouldStickToBottomRef.current = isAtBottom
      setShowScrollToBottom(!isAtBottom)
    }, [])

    const commitSessions = useCallback(
      async (
        nextSessions: AiOrganizeSession[],
        nextActiveSessionId = activeSessionIdRef.current
      ) => {
        sessionsRef.current = nextSessions
        setSessions(nextSessions)
        if (nextActiveSessionId) {
          activeSessionIdRef.current = nextActiveSessionId
          setActiveSessionId(nextActiveSessionId)
        }

        try {
          await saveAiOrganizeSessions(nextSessions)
          setSessionSaveError(null)
        } catch (e) {
          setSessionSaveError(String(e))
        }
      },
      []
    )

    const commitSession = useCallback(
      async (session: AiOrganizeSession) => {
        const nextSessions = upsertAiOrganizeSession(sessionsRef.current, session)
        await commitSessions(nextSessions, session.id)
      },
      [commitSessions]
    )

    // 流式回复期间只更新本地状态，最终内容仍由 commitSession 持久化。
    const patchMessageContent = useCallback((messageId: string, content: string) => {
      const sessionId = activeSessionIdRef.current
      if (!sessionId) return
      const currentSessions = sessionsRef.current
      const sessionIndex = currentSessions.findIndex(session => session.id === sessionId)
      if (sessionIndex < 0) return
      const session = currentSessions[sessionIndex]
      if (!session.messages.some(message => message.id === messageId)) return
      const nextSession: AiOrganizeSession = {
        ...session,
        updatedAt: Date.now(),
        messages: session.messages.map(message =>
          message.id === messageId ? { ...message, content } : message
        ),
      }
      const nextSessions = [...currentSessions]
      nextSessions[sessionIndex] = nextSession
      sessionsRef.current = nextSessions
      setSessions(nextSessions)
    }, [])

    const activateSnapshot = useCallback(
      (session: AiOrganizeSession, snapshot?: AiOrganizeSnapshot) => {
        activeSessionIdRef.current = session.id
        setActiveSessionId(session.id)
        if (!snapshot) {
          groupsRef.current = []
          activeSnapshotIdRef.current = null
          setActiveSnapshotId(null)
          setEditingSnapshotId(null)
          setGroups([])
          setWebsiteAdditions([])
          setPhase('idle')
          setRunId(null)
          setError(null)
          setNotConfigured(false)
          return
        }

        activeSnapshotIdRef.current = snapshot.id
        setActiveSnapshotId(snapshot.id)
        const nextGroups = toEditableGroups(snapshot.groups)
        groupsRef.current = nextGroups
        setGroups(nextGroups)
        setWebsiteAdditions(snapshot.websiteAdditions ?? [])
        setPhase('preview')
        setRunId(snapshot.runId ?? null)
        setError(null)
        setNotConfigured(false)
      },
      []
    )

    const activateSnapshotContextOnly = useCallback(
      (session: AiOrganizeSession, snapshot: AiOrganizeSnapshot) => {
        activeSessionIdRef.current = session.id
        activeSnapshotIdRef.current = snapshot.id
        setActiveSessionId(session.id)
        setActiveSnapshotId(snapshot.id)
        const nextGroups = toEditableGroups(snapshot.groups)
        groupsRef.current = nextGroups
        setGroups(nextGroups)
        setWebsiteAdditions(snapshot.websiteAdditions ?? [])
        setRunId(snapshot.runId ?? null)
        setError(null)
        setNotConfigured(false)
      },
      []
    )

    const activateSessionOnly = useCallback((session: AiOrganizeSession) => {
      activeSessionIdRef.current = session.id
      activeSnapshotIdRef.current = null
      groupsRef.current = []
      setActiveSessionId(session.id)
      setActiveSnapshotId(null)
      setEditingSnapshotId(null)
      setGroups([])
      setWebsiteAdditions([])
      setPhase('idle')
      setRunId(null)
      setError(null)
      setNotConfigured(false)
    }, [])

    const handleSelectSession = useCallback(
      (session: AiOrganizeSession) => {
        shouldStickToBottomRef.current = true
        setShowScrollToBottom(false)
        activateSessionOnly(session)
        setHistoryExpanded(false)
      },
      [activateSessionOnly]
    )

    const handleDeleteSession = useCallback(
      async (sessionId: string) => {
        if (isBusy) return
        const session = sessionsRef.current.find(item => item.id === sessionId)
        if (!session) return
        if (!window.confirm(translate('确定删除这个会话吗？'))) return

        const nextSessions = sessionsRef.current.filter(item => item.id !== sessionId)
        sessionsRef.current = nextSessions
        setSessions(nextSessions)
        await saveAiOrganizeSessions(nextSessions)

        if (activeSessionIdRef.current !== sessionId) return

        const nextSession = nextSessions[0] ?? null
        if (nextSession) {
          activateSessionOnly(nextSession)
          return
        }

        activeSessionIdRef.current = null
        activeSnapshotIdRef.current = null
        setActiveSessionId(null)
        setActiveSnapshotId(null)
        setEditingSnapshotId(null)
        setGroups([])
        setPhase('idle')
        setError(null)
        setNotConfigured(false)
        setRunId(null)
      },
      [activateSessionOnly, isBusy]
    )

    const handleSelectSnapshot = useCallback(
      (snapshot: AiOrganizeSnapshot) => {
        if (!activeSession) return
        const now = Date.now()
        const nextSession: AiOrganizeSession = {
          ...activeSession,
          updatedAt: now,
          activeSnapshotId: snapshot.id,
        }
        activateSnapshot(nextSession, snapshot)
        setEditingSnapshotId(null)
        void commitSession(nextSession)
      },
      [activeSession, activateSnapshot, commitSession]
    )

    const insertComposerCommand = useCallback(
      (command: ComposerCommand, fallbackInstruction: string) => {
        setComposerCommand(command)
        setComposerValue(current => {
          const trimmed = current.trim()
          return trimmed || fallbackInstruction
        })
        window.requestAnimationFrame(() => composerRef.current?.focus())
      },
      []
    )

    const handleInsertEditCommand = useCallback(
      async (snapshot: AiOrganizeSnapshot) => {
        if (activeSession) {
          const nextSession: AiOrganizeSession = {
            ...activeSession,
            updatedAt: Date.now(),
            activeSnapshotId: snapshot.id,
          }
          activateSnapshotContextOnly(nextSession, snapshot)
          setEditingSnapshotId(snapshot.id)
          void commitSession(nextSession)
        }
        insertComposerCommand(
          { kind: 'edit', snapshotId: snapshot.id },
          translate('参考此版布局继续优化。')
        )
      },
      [activeSession, activateSnapshotContextOnly, commitSession, insertComposerCommand]
    )

    const handleExitEditSnapshot = useCallback((snapshotId: string) => {
      setEditingSnapshotId(current => (current === snapshotId ? null : current))
      setComposerCommand(current =>
        current?.kind === 'edit' && current.snapshotId === snapshotId ? null : current
      )
    }, [])

    const persistCurrentPreview = useCallback(
      (nextGroups: EditableGroup[]) => {
        const currentSession = sessionsRef.current.find(
          session => session.id === activeSessionIdRef.current
        )
        const currentSnapshotId = activeSnapshotIdRef.current
        if (!currentSession || !currentSnapshotId) return

        const now = Date.now()
        const nextAiGroups = toAiGroups(nextGroups)
        const nextSession: AiOrganizeSession = {
          ...currentSession,
          updatedAt: now,
          snapshots: currentSession.snapshots.map(snapshot =>
            snapshot.id === currentSnapshotId
              ? {
                  ...snapshot,
                  groups: nextAiGroups,
                  summary: summarizeGroups(nextAiGroups),
                }
              : snapshot
          ),
        }
        void commitSession(nextSession)
      },
      [commitSession]
    )

    const {
      elapsedMs,
      isAnswerStreaming,
      reasoningActive,
      reasoningSegments,
      reasoningText,
      regenerateMessage,
      resetExecution,
      runChat,
      runClassification,
      statusTitle,
      stopRun,
      streamedContentLength,
      toolCallRecords,
      waitingForOutput,
    } = useAiOrganizeExecution({
      open,
      icons,
      customNames,
      phase,
      error,
      notConfigured,
      groups,
      sessionsRef,
      activeSessionIdRef,
      groupsRef,
      commitSession,
      updateMessageContent: patchMessageContent,
      activateSnapshot,
      setPhase,
      setError,
      setNotConfigured,
      setRunId,
      setEditingSnapshotId,
    })

    useEffect(() => {
      const transcript = transcriptRef.current
      if (!transcript) return
      if (!shouldStickToBottomRef.current) {
        setShowScrollToBottom(!isNearScrollBottom(transcript))
        return
      }
      transcript.scrollTop = transcript.scrollHeight
      setShowScrollToBottom(false)
    }, [activeSession?.messages.length, phase, reasoningText.length, streamedContentLength])

    useLayoutEffect(() => {
      if (!open || !visible) return
      scrollTranscriptToBottom('auto')
    }, [activeSessionId, open, scrollTranscriptToBottom, visible])

    const handleNewSession = useCallback(() => {
      shouldStickToBottomRef.current = true
      setShowScrollToBottom(false)
      const session = createAiOrganizeSession(translate('新的整理对话'))
      const nextSessions = upsertAiOrganizeSession(sessionsRef.current, session)
      sessionsRef.current = nextSessions
      setSessions(nextSessions)
      activeSessionIdRef.current = session.id
      activeSnapshotIdRef.current = null
      groupsRef.current = []
      setActiveSessionId(session.id)
      setActiveSnapshotId(null)
      setEditingSnapshotId(null)
      setGroups([])
      setWebsiteAdditions([])
      setComposerValue('')
      setComposerCommand(null)
      setError(null)
      setNotConfigured(false)
      setPhase('idle')
      resetExecution()
      setHistoryExpanded(false)
    }, [resetExecution])

    useEffect(() => {
      if (!open) return

      let active = true
      void loadAiOrganizeSessions()
        .then(loadedSessions => {
          if (!active) return
          sessionsRef.current = loadedSessions
          setSessions(loadedSessions)
          const firstSession = loadedSessions[0]
          if (firstSession) {
            activateSessionOnly(firstSession)
          } else {
            const session = createAiOrganizeSession(translate('新的整理对话'))
            sessionsRef.current = [session]
            setSessions([session])
            activeSessionIdRef.current = session.id
            activeSnapshotIdRef.current = null
            setActiveSessionId(session.id)
            setActiveSnapshotId(null)
          }
        })
        .catch(caughtError => {
          if (active) setSessionSaveError(String(caughtError))
        })
        .finally(() => {
          if (active) setSessionsLoaded(true)
        })

      return () => {
        active = false
        setGroups([])
        setWebsiteAdditions([])
        sessionsRef.current = []
        activeSessionIdRef.current = null
        activeSnapshotIdRef.current = null
        setSessions([])
        setActiveSessionId(null)
        setActiveSnapshotId(null)
        setEditingSnapshotId(null)
        setSessionsLoaded(false)
        setSessionSaveError(null)
        setComposerValue('')
        setComposerCommand(null)
        setPresetsExpanded(false)
      }
    }, [activateSessionOnly, open])

    const handleRenameGroup = (id: string, name: string) => {
      const nextGroups = groups.map(group =>
        group.id === id ? { ...group, folderName: name } : group
      )
      setGroups(nextGroups)
      persistCurrentPreview(nextGroups)
    }

    const handleRemoveIcon = (groupId: string, key: string) => {
      const nextGroups = groups.map(group =>
        group.id === groupId ? { ...group, iconKeys: group.iconKeys.filter(k => k !== key) } : group
      )
      setGroups(nextGroups)
      persistCurrentPreview(nextGroups)
    }

    const handleDropGroup = (groupId: string) => {
      const nextGroups = groups.filter(group => group.id !== groupId)
      setGroups(nextGroups)
      persistCurrentPreview(nextGroups)
    }

    const applicableGroups = useMemo(
      () => groups.filter(group => group.iconKeys.length >= 2),
      [groups]
    )

    useAiOrganizeRunState(
      phase,
      applicableGroups.length + (websiteAdditions?.length ?? 0),
      groups.length + (websiteAdditions?.length ?? 0),
      onRunStateChange
    )

    const dispatchPrompt = useCallback(
      async (prompt: string, command?: ComposerCommand | null, label?: string) => {
        const normalizedPrompt = prompt.trim()
        if (command) {
          // 剩余指令只有「修改布局」：参考当前预览上下文走整理通道。
          const instruction = normalizedPrompt || translate('参考此版布局继续优化。')
          await runClassification(instruction, label ?? getComposerCommandLabel())
          return
        }

        await runChat(normalizedPrompt)
      },
      [runChat, runClassification]
    )

    const {
      items: queuedPrompts,
      enqueue: enqueuePrompt,
      drain: drainQueuedPrompts,
      clear: clearQueuedPrompts,
    } = useQueuedPrompts((nextPrompt: QueuedPrompt) =>
      dispatchPrompt(nextPrompt.prompt, nextPrompt.command, nextPrompt.label)
    )

    const sendPrompt = useCallback(
      (prompt: string, label?: string, commandOverride?: ComposerCommand) => {
        const normalizedPrompt = prompt.trim()
        const command = commandOverride ?? composerCommand
        if (!normalizedPrompt && !command) return
        if (!sessionsLoaded || phase === 'applying') return
        shouldStickToBottomRef.current = true
        setShowScrollToBottom(false)
        setComposerValue('')
        setComposerCommand(null)
        if (phase === 'loading') {
          enqueuePrompt({
            id: createAiOrganizeId('queued-prompt'),
            prompt: normalizedPrompt,
            label,
            command: command ?? undefined,
          })
          return
        }
        void dispatchPrompt(normalizedPrompt, command, label).finally(drainQueuedPrompts)
      },
      [composerCommand, dispatchPrompt, drainQueuedPrompts, enqueuePrompt, phase, sessionsLoaded]
    )

    const handleComposerKeyDown = useCallback(
      (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        const action = resolveAiOrganizeComposerKeyAction({
          key: event.key,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          composerValue,
          hasComposerCommand: Boolean(composerCommand),
        })
        if (action === 'remove-command') {
          event.preventDefault()
          setComposerCommand(null)
          return
        }
        if (action !== 'send') return
        event.preventDefault()
        sendPrompt(composerValue)
      },
      [composerCommand, composerValue, sendPrompt]
    )

    const handleSelectPreset = useCallback((prompt: string) => {
      setComposerValue(prompt)
      setPresetsExpanded(false)
      window.requestAnimationFrame(() => composerRef.current?.focus())
    }, [])

    const handleApply = useCallback(async () => {
      if (applicableGroups.length === 0 && (websiteAdditions?.length ?? 0) === 0) {
        toast.info(translate('没有可应用的分组。'), {
          key: 'ai-organize',
          title: translate('AI 智能整理'),
        })
        return
      }

      setPhase('applying')
      try {
        const aiGroups: AiGroup[] = applicableGroups.map(group => ({
          folder_name: group.folderName,
          icon_keys: group.iconKeys,
          folder_size: group.folderSize,
        }))
        const version = activeSession?.snapshots.find(
          item => item.id === activeSnapshotId
        )?.layoutVersion
        if (!version) throw new Error(translate('该方案没有布局版本，请重新生成。'))
        await invoke('ai_layout_request', {
          action: 'commit',
          input: { groups: aiGroups, websites: websiteAdditions ?? [], version },
        })
        if (runId && aiGroups.length) {
          await invoke('ai_organize_record_apply', { runId, groups: aiGroups }).catch(e => {
            console.warn('Failed to record AI organize apply:', e)
          })
        }
        await onApplied()
        toast.success(
          translate('已应用 AI 整理：新建 {count} 个分组文件夹，添加 {websites} 个网页图标。', {
            count: applicableGroups.length,
            websites: websiteAdditions?.length ?? 0,
          }),
          {
            key: 'ai-organize',
            title: translate('AI 智能整理'),
          }
        )
        setPhase('idle')
        setError(null)
      } catch (e) {
        setError(String(e))
        toast.error(String(e), { title: translate('AI 智能整理') })
        setPhase('preview')
      }
    }, [
      applicableGroups,
      activeSession,
      activeSnapshotId,
      onApplied,
      runId,
      toast,
      websiteAdditions,
    ])

    useImperativeHandle(
      ref,
      () => ({
        applyPreview: () => void handleApply(),
      }),
      [handleApply]
    )

    if (!open || !visible) return null
    return (
      <div className="relative h-full w-full">
        <section
          aria-label={translate('AI 智能整理')}
          className="flex h-full w-full flex-col overflow-hidden"
        >
          <WindowTitlebar frame={frame}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Bot aria-hidden="true" className="accent-foreground size-5 shrink-0" />
              <h1 className="shrink-0 text-sm font-medium">{translate('AI 智能整理')}</h1>
              <span className="truncate text-xs text-muted-foreground" title={statusTitle}>
                {statusTitle}
              </span>
            </div>
            <AiOrganizePanelHeaderActions
              historyButtonRef={historyButtonRef}
              historyExpanded={historyExpanded}
              isBusy={isBusy}
              historyLabel={translate('会话历史')}
              newChatLabel={translate('新对话')}
              onToggleHistory={() => setHistoryExpanded(expanded => !expanded)}
              onNewSession={handleNewSession}
            />
            <AiOrganizeHistoryMenu
              expanded={historyExpanded}
              menuRef={historyMenuRef}
              prefersReducedMotion={prefersReducedMotion}
              sessionsLoaded={sessionsLoaded}
              sessions={sessions}
              activeSessionId={activeSessionId}
              isBusy={isBusy}
              onNewSession={handleNewSession}
              onSelectSession={handleSelectSession}
              onDeleteSession={handleDeleteSession}
            />
          </WindowTitlebar>

          <div className="min-h-0 flex-1 overflow-hidden border-t border-border/80 bg-card">
            <div className="relative flex h-full min-h-0 flex-col px-4">
              {sessionSaveError ? (
                <div className="shrink-0 py-2">
                  <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                    {translate('会话保存失败：{error}', { error: sessionSaveError })}
                  </div>
                </div>
              ) : null}

              <NativeScrollArea asChild>
                <div
                  ref={transcriptRef}
                  onScroll={handleTranscriptScroll}
                  className="-mr-4 min-h-0 flex-1 overflow-y-auto py-4 pr-4"
                >
                  <div className="space-y-4">
                    {activeSession?.messages.length ? (
                      activeSession.messages.map((message, index) => {
                        const isUser = message.role === 'user'
                        const failed = message.status === 'failed'
                        const running = message.status === 'running'
                        // 生成中实时计时；完成后展示持久化的总耗时。
                        const chainText = running ? reasoningText : (message.reasoning ?? '')
                        // 思考链流式：推理输出中，或运行仍在等待可见输出（整理全程）。
                        const chainStreaming = running && (reasoningActive || waitingForOutput)
                        // 多轮 agent 循环：分段推理 + 工具调用交错渲染。
                        const messageSegments = running
                          ? reasoningSegments
                          : (message.reasoningSegments ?? [])
                        const messageToolCalls = running
                          ? toolCallRecords
                          : (message.toolCalls ?? [])
                        const hasAgentTrace =
                          messageSegments.length > 0 || messageToolCalls.length > 0
                        const hasChain = Boolean(chainText.trim())
                        const showLoaderRow =
                          running &&
                          !hasChain &&
                          messageSegments.length === 0 &&
                          !failed &&
                          message.content.trim().length === 0
                        const snapshotIndex =
                          !isUser && message.snapshotId
                            ? activeSnapshots.findIndex(
                                snapshot => snapshot.id === message.snapshotId
                              )
                            : -1
                        const messageSnapshot =
                          snapshotIndex >= 0 ? activeSnapshots[snapshotIndex] : null
                        const isLatestMessage = index === (activeSession?.messages.length ?? 0) - 1

                        if (isUser) {
                          return (
                            <ChatMessageUser key={message.id}>
                              <p className="whitespace-pre-wrap break-words">{message.content}</p>
                            </ChatMessageUser>
                          )
                        }

                        if (showLoaderRow) {
                          return <ChatLoaderDots key={message.id} />
                        }

                        return (
                          <ChatMessageAssistant key={message.id}>
                            {hasAgentTrace || hasChain || running || message.responseMs ? (
                              <ChatAgentTrace
                                messageKey={message.id}
                                segments={messageSegments}
                                toolCalls={messageToolCalls}
                                streamingText={chainText}
                                streaming={chainStreaming}
                                running={running}
                                responseMs={running ? elapsedMs : message.responseMs}
                              />
                            ) : null}
                            {failed ? (
                              <p className="whitespace-pre-wrap break-words text-sm leading-5 text-red-700 dark:text-red-200">
                                {message.content}
                              </p>
                            ) : (
                              <div className="text-sm leading-5 text-foreground">
                                <AiMarkdown
                                  content={
                                    isAnswerStreaming ? `${message.content}▍` : message.content
                                  }
                                />
                              </div>
                            )}
                            {message.error ? (
                              <p className="mt-1 break-words text-xs opacity-80">{message.error}</p>
                            ) : null}
                            {!running ? (
                              <AiMessageActions
                                content={message.content}
                                failed={failed}
                                alwaysVisible={isLatestMessage}
                                onRegenerate={() => regenerateMessage(message)}
                              />
                            ) : null}
                            {messageSnapshot ? (
                              <AiOrganizeMessagePreview
                                messageKey={message.id}
                                snapshot={messageSnapshot}
                                snapshotIndex={snapshotIndex}
                                isActive={messageSnapshot.id === activeSnapshotId}
                                isLatestMessage={isLatestMessage}
                                activeSnapshotId={activeSnapshotId}
                                editingSnapshotId={editingSnapshotId}
                                groups={groups}
                                phase={phase}
                                iconByKey={iconByKey}
                                resolveIconName={resolveIconName}
                                onPreviewSnapshot={handleSelectSnapshot}
                                onInsertEditCommand={handleInsertEditCommand}
                                onExitEditSnapshot={handleExitEditSnapshot}
                                onRenameGroup={handleRenameGroup}
                                onDropGroup={handleDropGroup}
                                onRemoveIcon={handleRemoveIcon}
                              />
                            ) : null}
                          </ChatMessageAssistant>
                        )
                      })
                    ) : sessionsLoaded ? (
                      <AiOrganizeSuggestions
                        onSelectPreset={(prompt, label) => sendPrompt(prompt, label)}
                      />
                    ) : null}
                  </div>
                </div>
              </NativeScrollArea>

              <div className="relative shrink-0 pb-3 pt-1">
                <AiScrollToBottomButton
                  show={showScrollToBottom}
                  onClick={() => scrollTranscriptToBottom()}
                />
                <AiOrganizeComposer
                  phase={phase}
                  sessionsLoaded={sessionsLoaded}
                  composerRef={composerRef}
                  composerValue={composerValue}
                  setComposerValue={setComposerValue}
                  composerCommand={composerCommand}
                  setComposerCommand={setComposerCommand}
                  presetsExpanded={presetsExpanded}
                  setPresetsExpanded={setPresetsExpanded}
                  presetsButtonRef={presetsButtonRef}
                  presetsMenuRef={presetsMenuRef}
                  queuedPrompts={queuedPrompts}
                  clearQueuedPrompts={clearQueuedPrompts}
                  aiConfig={aiConfig}
                  onUpdateAiConfig={updateAiConfig}
                  onComposerKeyDown={handleComposerKeyDown}
                  onSelectPreset={handleSelectPreset}
                  onSendPrompt={sendPrompt}
                  onStopRun={stopRun}
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    )
  }
)
