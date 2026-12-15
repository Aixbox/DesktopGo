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
import type { PersistedLayout } from '../icon-grid/model'
import { arrangeCardLayout, compactCardLayout, draftGroups, editCardLayout } from './draftLayout'
import { useShortcutUsage } from '../../lib/search/useShortcutUsage'
import { frequentShortcuts } from './smartLayout'
import { compactSession } from './agentContext'
import { useAiLaunchpadPreview } from './useAiLaunchpadPreview'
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
import { AiMessageActions } from './AiMessageActions'
import { AiScrollToBottomButton } from './AiScrollToBottomButton'
import { ChatAgentTrace } from '@/components/chat/ChatAgentTrace'
import { AiTurnRail, ArchivedTurns } from './AiTurnRail'
import { AiTaskStatus } from './AiTaskStatus'
import { ChatMessageAssistant, ChatMessageUser } from '@/components/chat/ChatMessage'
import { AiOrganizeMessagePreview } from './AiOrganizeMessagePreview'
import { AiOrganizeSuggestions } from './AiOrganizeSuggestions'
import {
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
import {
  hasTranscriptSelection,
  resolveAiOrganizeComposerKeyAction,
} from './aiOrganizePanelInteraction'

export type { AiOrganizePanelHandle } from './aiOrganizePanelTypes'
export type { AiOrganizePanelRunState } from './useAiOrganizeRunState'

export const AiOrganizePanel = forwardRef<AiOrganizePanelHandle, AiOrganizePanelProps>(
  function AiOrganizePanel(
    { frame, open = true, visible = open, icons, customNames, onRunStateChange, onApplied },
    ref
  ) {
    const toast = useToast()
    const { state: shortcutUsage, loadError: usageError } = useShortcutUsage()
    const frequent = useMemo(
      () => (usageError ? [] : frequentShortcuts(shortcutUsage)),
      [shortcutUsage, usageError]
    )
    const prefersReducedMotion = useReducedMotion()
    const [phase, setPhase] = useState<Phase>('idle')
    const [error, setError] = useState<string | null>(null)
    const [manualLayout, setManualLayout] = useState<PersistedLayout>()
    const [inspector, setInspector] = useState<'usage' | 'memory' | null>(null)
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

    const activateSnapshot = useCallback(
      (session: AiOrganizeSession, snapshot?: AiOrganizeSnapshot) => {
        setManualLayout(undefined)
        activeSessionIdRef.current = session.id
        setActiveSessionId(session.id)
        if (!snapshot) {
          activeSnapshotIdRef.current = null
          setActiveSnapshotId(null)
          setEditingSnapshotId(null)
          setGroups([])
          setWebsiteAdditions([])
          setPhase('idle')
          setRunId(null)
          setError(null)
          return
        }

        activeSnapshotIdRef.current = snapshot.id
        setActiveSnapshotId(snapshot.id)
        const nextGroups = toEditableGroups(snapshot.groups)
        setGroups(nextGroups)
        setWebsiteAdditions(snapshot.websiteAdditions ?? [])
        setPhase('preview')
        setRunId(snapshot.runId ?? null)
        setError(null)
      },
      []
    )

    const activateSessionOnly = useCallback((session: AiOrganizeSession) => {
      activeSessionIdRef.current = session.id
      activeSnapshotIdRef.current = null
      setManualLayout(undefined)
      setComposerCommand(null)
      setComposerValue(text => (text === translate('参考此版布局继续优化。') ? '' : text))
      setActiveSessionId(session.id)
      setActiveSnapshotId(null)
      setEditingSnapshotId(null)
      setGroups([])
      setWebsiteAdditions([])
      setPhase('idle')
      setRunId(null)
      setError(null)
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
        if (activeSnapshotIdRef.current === snapshot.id) {
          setEditingSnapshotId(snapshot.id)
        } else if (activeSession) {
          const nextSession: AiOrganizeSession = {
            ...activeSession,
            updatedAt: Date.now(),
            activeSnapshotId: snapshot.id,
          }
          activateSnapshot(nextSession, snapshot)
          setEditingSnapshotId(snapshot.id)
          void commitSession(nextSession)
        }
        insertComposerCommand(
          { kind: 'edit', snapshotId: snapshot.id },
          translate('参考此版布局继续优化。')
        )
      },
      [activeSession, activateSnapshot, commitSession, insertComposerCommand]
    )

    const handleExitEditSnapshot = useCallback((snapshotId: string) => {
      setEditingSnapshotId(current => (current === snapshotId ? null : current))
      setComposerCommand(current =>
        current?.kind === 'edit' && current.snapshotId === snapshotId ? null : current
      )
    }, [])

    const exitPreview = () => {
      if (!activeSession) return
      if (phase === 'loading') {
        stopRun()
        activeSnapshotIdRef.current = null
        setActiveSnapshotId(null)
        setEditingSnapshotId(null)
        setComposerCommand(null)
        setGroups([])
        setManualLayout(undefined)
        setWebsiteAdditions([])
        return
      }
      activateSessionOnly(activeSession)
    }

    const currentSnapshot = activeSnapshots.find(item => item.id === activeSnapshotId)
    const currentLayout = activeSnapshotId ? (manualLayout ?? currentSnapshot?.layout) : undefined
    const syncPreview = useCallback((layout: PersistedLayout) => {
      setManualLayout(layout)
      const groups = draftGroups(layout)
      setGroups(previous => {
        const unchanged =
          previous.length === groups.length &&
          previous.every((group, index) => {
            const next = groups[index]
            return (
              group.folderName === next.folder_name &&
              group.folderSize === next.folder_size &&
              group.iconKeys.length === next.icon_keys.length &&
              group.iconKeys.every((key, i) => key === next.icon_keys[i])
            )
          })
        return unchanged ? previous : toEditableGroups(groups)
      })
    }, [])
    const restorePreview = useCallback(
      (snapshotId: string, layout: PersistedLayout) => {
        const session = sessionsRef.current.find(item => item.id === activeSessionIdRef.current)
        const previous = session?.snapshots.find(item => item.id === snapshotId)
        if (!session || !previous) return
        activateSnapshot(session, previous)
        setEditingSnapshotId(null)
        syncPreview(layout)
      },
      [activateSnapshot, syncPreview]
    )
    const persistCurrentPreview = useCallback(
      (nextGroups: EditableGroup[]) => {
        const currentSession = sessionsRef.current.find(
          session => session.id === activeSessionIdRef.current
        )
        const currentSnapshotId = activeSnapshotIdRef.current
        if (!currentSession || !currentSnapshotId) return

        const now = Date.now()
        const layout = currentLayout ? editCardLayout(currentLayout, groups, nextGroups) : undefined
        if (layout) setManualLayout(layout)
        const nextAiGroups = toAiGroups(nextGroups)
        const nextSession: AiOrganizeSession = {
          ...currentSession,
          updatedAt: now,
          snapshots: currentSession.snapshots.map(snapshot =>
            snapshot.id === currentSnapshotId
              ? {
                  ...snapshot,
                  layout,
                  groups: nextAiGroups,
                  summary: summarizeGroups(nextAiGroups),
                }
              : snapshot
          ),
        }
        void commitSession(nextSession)
      },
      [commitSession, currentLayout, groups]
    )

    const {
      elapsedMs,
      reply,
      usage,
      regenerateMessage,
      resetExecution,
      run,
      statusTitle,
      stopRun,
    } = useAiOrganizeExecution({
      open,
      frequent,
      phase,
      error,
      sessionsRef,
      activeSessionIdRef,
      activeSnapshotIdRef,
      commitSession,
      activateSnapshot,
      setPhase,
      setError,
      setEditingSnapshotId,
    })
    const {
      items: queuedPrompts,
      enqueue: enqueuePrompt,
      drain: drainQueuedPrompts,
      clear: clearQueuedPrompts,
    } = useQueuedPrompts(
      useCallback((item: QueuedPrompt) => run(item.prompt, Boolean(item.command)), [run])
    )
    useEffect(() => {
      clearQueuedPrompts()
    }, [activeSessionId, clearQueuedPrompts])

    useEffect(() => {
      const transcript = transcriptRef.current
      if (!transcript) return
      if (!shouldStickToBottomRef.current || hasTranscriptSelection(transcript)) {
        setShowScrollToBottom(!isNearScrollBottom(transcript))
        return
      }
      transcript.scrollTop = transcript.scrollHeight
      setShowScrollToBottom(false)
    }, [activeSession?.messages.length, activeSession?.archivedMessages?.length, phase, reply])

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
      setActiveSessionId(session.id)
      setActiveSnapshotId(null)
      setEditingSnapshotId(null)
      setGroups([])
      setWebsiteAdditions([])
      setComposerValue('')
      setComposerCommand(null)
      setError(null)
      setPhase('idle')
      setManualLayout(undefined)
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
      const valid = currentLayout
        ? nextGroups.filter(group => group.iconKeys.length >= 2)
        : nextGroups
      setGroups(valid)
      persistCurrentPreview(valid)
    }

    const handleDropGroup = (groupId: string) => {
      const nextGroups = groups.filter(group => group.id !== groupId)
      setGroups(nextGroups)
      persistCurrentPreview(nextGroups)
    }

    const handleArrangeLayout = (mode: 'balanced' | 'compact' | 'zones' | 'folders_only') => {
      if (!currentLayout) return
      try {
        setManualLayout(
          mode === 'compact'
            ? compactCardLayout(currentLayout)
            : arrangeCardLayout(currentLayout, frequent, mode)
        )
        toast.success(translate('已重新排列预览，分组保持不变。'))
      } catch (error) {
        toast.error(translate('无法预览布局：{error}', { error: String(error) }))
      }
    }

    const applicableGroups = useMemo(
      () => groups.filter(group => group.iconKeys.length >= 2),
      [groups]
    )
    const version = currentSnapshot?.layoutVersion
    const draft = useMemo(
      () => ({
        version,
        layout: currentLayout,
        onRestore: restorePreview,
        sourcePreview: currentSnapshot?.sourcePreview,
        onSync: syncPreview,
        groups: toAiGroups(applicableGroups),
        websites: websiteAdditions ?? [],
      }),
      [
        applicableGroups,
        version,
        websiteAdditions,
        currentLayout,
        syncPreview,
        restorePreview,
        currentSnapshot?.sourcePreview,
      ]
    )

    useAiOrganizeRunState(
      phase,
      Number(Boolean(currentLayout)) + applicableGroups.length + (websiteAdditions?.length ?? 0),
      Number(Boolean(currentLayout)) + groups.length + (websiteAdditions?.length ?? 0),
      onRunStateChange,
      activeSnapshots.length > 0
    )

    const localCommand = useCallback(
      (text: string) => {
        if (text === '/usage' || text === '/memory') {
          setInspector(text === '/usage' ? 'usage' : 'memory')
          return true
        }
        if (!['/retry', '/compact', '/clear'].includes(text)) return false
        if (isBusy) {
          toast.info(translate('请等待当前任务结束。'))
          return true
        }
        if (text === '/clear') handleNewSession()
        if (text === '/compact' && activeSession) {
          const next = compactSession(activeSession, 2)
          if (next === activeSession) toast.info(translate('暂无需要压缩的历史。'))
          else {
            void commitSession(next)
            toast.success(translate('已压缩历史，原消息仍可查看。'))
          }
        }
        if (text === '/retry') {
          const message = activeSession?.messages[activeSession.messages.length - 1]
          if (message?.role === 'assistant')
            void drainQueuedPrompts(() => regenerateMessage(message))
          else toast.info(translate('暂无可恢复的任务。'))
        }
        return true
      },
      [
        activeSession,
        commitSession,
        drainQueuedPrompts,
        handleNewSession,
        isBusy,
        regenerateMessage,
        toast,
      ]
    )

    const sendPrompt = useCallback(
      (prompt: string, label?: string, commandOverride?: ComposerCommand) => {
        const normalizedPrompt = prompt.trim()
        const command = commandOverride ?? composerCommand
        if (!normalizedPrompt && !command) return
        if (!sessionsLoaded || phase === 'applying') return
        if (localCommand(normalizedPrompt)) {
          setComposerValue('')
          return
        }
        if (
          !enqueuePrompt({
            id: createAiOrganizeId('queued-prompt'),
            prompt: normalizedPrompt || translate('参考此版布局继续优化。'),
            command: command ?? undefined,
            label,
          })
        ) {
          toast.info(translate('队列已满，最多排队 10 条消息。'))
          return
        }
        shouldStickToBottomRef.current = true
        setShowScrollToBottom(false)
        setComposerValue('')
        setComposerCommand(null)
      },
      [composerCommand, enqueuePrompt, phase, sessionsLoaded, toast, localCommand]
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

    const handleApply = async (pending: Promise<string>) => {
      if (
        !currentLayout &&
        applicableGroups.length === 0 &&
        (websiteAdditions?.length ?? 0) === 0
      ) {
        toast.info(translate('没有可应用的分组。'), {
          key: 'ai-organize',
          title: translate('AI 智能整理'),
        })
        return
      }

      setPhase('applying')
      try {
        const previewId = await pending
        if (!version) throw new Error(translate('该方案没有布局版本，请重新生成。'))
        const { groups: aiGroups } = await invoke<{ groups: typeof draft.groups }>(
          'ai_layout_request',
          {
            action: 'commit',
            input: { version, previewId },
          }
        )
        if (runId) {
          await invoke('ai_organize_record_apply', { runId, groups: aiGroups }).catch(e => {
            console.warn('Failed to record AI organize apply:', e)
          })
        }
        // The layout has already been committed. A failed icon refresh must not
        // offer to apply the same draft again.
        void Promise.resolve()
          .then(onApplied)
          .catch(error => toast.error(String(error)))
        toast.success(translate('已应用布局。'), {
          key: 'ai-organize',
          title: translate('AI 智能整理'),
        })
        exitPreview()
      } catch (e) {
        setError(String(e))
        toast.error(String(e), { title: translate('AI 智能整理') })
        setPhase('preview')
      }
    }

    const { apply, reveal } = useAiLaunchpadPreview(
      phase,
      activeSnapshotId,
      draft,
      handleApply,
      exitPreview
    )

    useImperativeHandle(
      ref,
      () => ({
        applyPreview: apply,
        showPreview: reveal,
      }),
      [apply, reveal]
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

              <div className="relative -mr-4 flex min-h-0 flex-1">
                <NativeScrollArea asChild>
                  <div
                    ref={transcriptRef}
                    onScroll={handleTranscriptScroll}
                    data-app-context-menu-trigger="true"
                    onContextMenu={event => {
                      if (!hasTranscriptSelection(event.currentTarget)) event.preventDefault()
                    }}
                    className={`min-w-0 flex-1 select-text overflow-y-auto py-4 [&_button]:select-none [&_summary]:select-none ${activeSession?.messages.length ? 'pr-10' : 'pr-4'}`}
                  >
                    <div className="space-y-4">
                      {activeSession?.archivedMessages?.length ? (
                        <ArchivedTurns messages={activeSession.archivedMessages} />
                      ) : null}
                      {activeSession?.messages.length ? (
                        activeSession.messages.map((message, index) => {
                          const isUser = message.role === 'user'
                          const failed = message.status === 'failed'
                          const running =
                            phase === 'loading' &&
                            message.status === 'running' &&
                            index === activeSession.messages.length - 1
                          const waitingForContent =
                            running &&
                            !reply.parts.some(part => part.type === 'tool' || part.text.trim())
                          const snapshotIndex =
                            !isUser && message.snapshotId
                              ? activeSnapshots.findIndex(
                                  snapshot => snapshot.id === message.snapshotId
                                )
                              : -1
                          const messageSnapshot =
                            snapshotIndex >= 0 ? activeSnapshots[snapshotIndex] : null
                          const isLatestMessage =
                            index === (activeSession?.messages.length ?? 0) - 1

                          if (isUser) {
                            return (
                              <ChatMessageUser key={message.id} turnId={message.id}>
                                <p className="whitespace-pre-wrap break-words">{message.content}</p>
                              </ChatMessageUser>
                            )
                          }

                          if (waitingForContent) return null

                          return (
                            <ChatMessageAssistant key={message.id}>
                              <ChatAgentTrace
                                message={message}
                                liveParts={running ? reply.parts : undefined}
                                responseMs={running ? undefined : message.responseMs}
                              />
                              {message.error ? (
                                <p className="mt-1 break-words text-xs opacity-80">
                                  {translate(message.error)}
                                </p>
                              ) : null}
                              {!running ? (
                                <AiMessageActions
                                  content={message.content}
                                  failed={failed}
                                  alwaysVisible={isLatestMessage}
                                  onRegenerate={() =>
                                    void drainQueuedPrompts(() => regenerateMessage(message))
                                  }
                                />
                              ) : null}
                              {messageSnapshot ? (
                                <AiOrganizeMessagePreview
                                  key={messageSnapshot.id}
                                  snapshot={messageSnapshot}
                                  snapshotIndex={snapshotIndex}
                                  isActive={messageSnapshot.id === activeSnapshotId}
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
                                  onArrangeLayout={currentLayout ? handleArrangeLayout : undefined}
                                  paged={Boolean(
                                    currentLayout?.columns &&
                                    currentLayout.pageSize &&
                                    !currentLayout.scrollGroups
                                  )}
                                  onRemoveIcon={handleRemoveIcon}
                                />
                              ) : null}
                            </ChatMessageAssistant>
                          )
                        })
                      ) : sessionsLoaded && !activeSession?.archivedMessages?.length ? (
                        <AiOrganizeSuggestions
                          onSelectPreset={(prompt, label) => sendPrompt(prompt, label)}
                        />
                      ) : null}
                    </div>
                  </div>
                </NativeScrollArea>
                {activeSession && (
                  <AiTurnRail
                    key={activeSession.id}
                    session={activeSession}
                    transcript={transcriptRef}
                    followRef={shouldStickToBottomRef}
                  />
                )}
              </div>

              <div className="relative shrink-0 pb-3 pt-1">
                <AiScrollToBottomButton
                  show={showScrollToBottom}
                  onClick={() => scrollTranscriptToBottom()}
                />
                {phase === 'loading' && <AiTaskStatus reply={reply} elapsedMs={elapsedMs} />}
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
                  inspector={inspector}
                  setInspector={setInspector}
                  session={activeSession}
                  usage={phase === 'loading' ? usage : undefined}
                  onLocalCommand={localCommand}
                  onResumeQueue={() => void drainQueuedPrompts()}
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
