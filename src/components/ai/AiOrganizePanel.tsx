import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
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
import { translate, useI18n } from '@/lib/i18n'
import { Assistant } from './conversation/Assistant'
import { useConversation } from './conversation/useConversation'
import { textFor } from './conversation/messages'
import { runner } from './conversation/run'
import { openUsageSettings } from '../settings/aiUsage/navigation'
import { useToast } from '@/components/ui/toast'
import type { PersistedLayout } from '../icon-grid/model'
import { arrangeCardLayout, compactCardLayout, draftGroups, editCardLayout } from './draftLayout'
import { useShortcutUsage } from '../../lib/search/useShortcutUsage'
import { frequentShortcuts } from './smartLayout'
import { compactSession } from './agentContext'
import { selectSavedPlan, updatePlan } from './aiSessionRun'
import type { OrganizeSnapshot } from './organizePlan'
import { useAiLaunchpadPreview } from './useAiLaunchpadPreview'
import {
  createAiOrganizeId,
  createAiOrganizeSession,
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
import { useTranscriptScroll } from './useTranscriptScroll'
import { ChatAgentTrace } from '@/components/chat/ChatAgentTrace'
import { AiTurnRail, ArchivedTurns } from './AiTurnRail'
import { AiTaskStatus } from './AiTaskStatus'
import { ChatMessageAssistant, ChatMessageUser } from '@/components/chat/ChatMessage'
import { AiOrganizeMessagePreview } from './AiOrganizeMessagePreview'
import { AiOrganizeSuggestions } from './AiOrganizeSuggestions'
import {
  getEditPrompt,
  toAiGroups,
  toEditableGroups,
  type AiComposerCommand as ComposerCommand,
  type AiOrganizePhase as Phase,
  type EditableAiGroup as EditableGroup,
  type QueuedAiPrompt as QueuedPrompt,
} from './aiOrganizePanelModel'
import { useAiOrganizeExecution } from './useAiOrganizeExecution'
import { startupMessage, useAiSessionStartup } from './useAiSessionStartup'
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
    const selectionRef = useRef(0)
    const [selecting, setSelecting] = useState(false)
    const [inspector, setInspector] = useState<'usage' | 'memory' | null>(null)
    const [groups, setGroups] = useState<EditableGroup[]>([])
    const [sessions, setSessions] = useState<AiOrganizeSession[]>([])
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
    const conversation = useConversation(activeSessionId, open)
    const english = useI18n().language === 'en'
    const text = textFor(english)
    const runAssistant = useMemo(
      () => runner(conversation, english, toast),
      [conversation, english, toast]
    )
    const [activeSnapshotId, setActiveSnapshotId] = useState<string | null>(null)
    const [editingSnapshotId, setEditingSnapshotId] = useState<string | null>(null)
    const [composerValue, setComposerValue] = useState('')
    const [composerCommand, setComposerCommand] = useState<ComposerCommand | null>(null)
    const [sessionSaveError, setSessionSaveError] = useState<string | null>(null)
    const [historyExpanded, setHistoryExpanded] = useState(false)
    const [presetsExpanded, setPresetsExpanded] = useState(false)
    const { transcriptRef, followRef, showScrollToBottom, scrollToBottom } = useTranscriptScroll(
      activeSessionId,
      open && visible
    )
    const sessionsRef = useRef<AiOrganizeSession[]>([])
    const activeSessionIdRef = useRef<string | null>(null)
    const activeSnapshotIdRef = useRef<string | null>(null)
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

    const activeSnapshots = useMemo(
      () => activeSession?.snapshots ?? [],
      [activeSession?.snapshots]
    )
    const currentSnapshot = activeSnapshots.find(item => item.id === activeSnapshotId)
    const currentLayout = currentSnapshot?.layout
    const websiteAdditions = currentSnapshot?.websiteAdditions
    const runId = currentSnapshot?.runId

    useEffect(() => {
      sessionsRef.current = sessions
    }, [sessions])

    useEffect(() => {
      activeSessionIdRef.current = activeSessionId
    }, [activeSessionId])

    useEffect(() => {
      activeSnapshotIdRef.current = activeSnapshotId
    }, [activeSnapshotId])

    const activateSnapshot = useCallback(
      (session: AiOrganizeSession, snapshot?: AiOrganizeSnapshot) => {
        selectionRef.current++
        setSelecting(false)
        activeSessionIdRef.current = session.id
        activeSnapshotIdRef.current = snapshot?.id ?? null
        setActiveSessionId(session.id)
        setActiveSnapshotId(snapshot?.id ?? null)
        setEditingSnapshotId(null)
        setComposerCommand(null)
        setComposerValue(text => (text === getEditPrompt() ? '' : text))
        setGroups(snapshot ? toEditableGroups(snapshot.groups) : [])
        setPhase(snapshot ? 'preview' : 'idle')
        setError(null)
      },
      []
    )

    const receiveSessions = useCallback(
      (loaded: AiOrganizeSession[]) => {
        const next = loaded.length ? loaded : [createAiOrganizeSession(translate('新的整理对话'))]
        sessionsRef.current = next
        setSessions(next)
        activateSnapshot(next[0])
      },
      [activateSnapshot]
    )
    const { sessionsLoaded, canWrite, failure, retry } = useAiSessionStartup(open, receiveSessions)
    const isBusy = !sessionsLoaded || selecting || phase === 'loading' || phase === 'applying'
    const commitSession = useCallback(
      async (session: AiOrganizeSession) => {
        if (!canWrite()) return
        const next = upsertAiOrganizeSession(sessionsRef.current, session)
        sessionsRef.current = next
        setSessions(next)
        activeSessionIdRef.current = session.id
        setActiveSessionId(session.id)
        try {
          await saveAiOrganizeSessions(next)
          if (canWrite()) setSessionSaveError(null)
        } catch (e) {
          if (canWrite()) setSessionSaveError(String(e))
        }
      },
      [canWrite]
    )

    const handleSelectSession = useCallback(
      (session: AiOrganizeSession) => {
        if (session.id !== activeSessionIdRef.current) activateSnapshot(session)
        setHistoryExpanded(false)
      },
      [activateSnapshot]
    )

    const handleDeleteSession = useCallback(
      async (sessionId: string) => {
        if (isBusy || !canWrite()) return
        const session = sessionsRef.current.find(item => item.id === sessionId)
        if (!session) return
        const active = activeSessionIdRef.current
        const current = () =>
          canWrite() &&
          activeSessionIdRef.current === active &&
          sessionsRef.current.find(item => item.id === sessionId) === session
        setSelecting(true)
        try {
          const removed = await conversation.clear(
            sessionId,
            `${session.title}\n${text('删除会话将一并清除方案及撤销凭据，确定继续吗？')}`,
            current
          )
          if (!removed || !current()) return
          const remaining = sessionsRef.current.filter(item => item.id !== sessionId)
          try {
            await saveAiOrganizeSessions(remaining)
          } catch (e) {
            if (canWrite()) setSessionSaveError(String(e))
            return
          }
          if (!current()) return
          sessionsRef.current = remaining
          setSessions(remaining)
          setSessionSaveError(null)
        } catch (e) {
          conversation.error(e)
          return
        } finally {
          setSelecting(false)
        }

        if (activeSessionIdRef.current !== sessionId) return

        const nextSession = sessionsRef.current[0] ?? null
        if (nextSession) {
          activateSnapshot(nextSession)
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
      },
      [activateSnapshot, isBusy, canWrite, conversation, text]
    )

    const handleSelectSnapshot = useCallback(
      async (snapshot: AiOrganizeSnapshot) => {
        if (!activeSession || isBusy) return false
        setSelecting(true)
        const token = ++selectionRef.current
        const stillSelected = () =>
          token === selectionRef.current && activeSessionIdRef.current === activeSession.id
        try {
          const current = await invoke<OrganizeSnapshot>('ai_layout_request', {
            action: 'snapshot',
            input: {},
          })
          if (!stillSelected()) return false
          const session = sessionsRef.current.find(item => item.id === activeSession.id)
          const saved = session?.snapshots.find(item => item.id === snapshot.id)
          if (
            !session ||
            !saved ||
            session.messages[session.messages.length - 1]?.status === 'running'
          )
            return false
          const selected = selectSavedPlan(saved, current)
          const next = {
            ...session,
            updatedAt: Date.now(),
            activeSnapshotId: selected.id,
            snapshots: session.snapshots.map(plan => (plan.id === selected.id ? selected : plan)),
          }
          activateSnapshot(next, selected)
          void commitSession(next)
          return true
        } catch (error) {
          if (stillSelected())
            toast.error(
              translate('无法预览布局：{error}', {
                error: error instanceof Error ? translate(error.message) : String(error),
              })
            )
          return false
        } finally {
          if (stillSelected()) setSelecting(false)
        }
      },
      [activeSession, activateSnapshot, commitSession, isBusy, toast]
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
        if (activeSnapshotIdRef.current !== snapshot.id && !(await handleSelectSnapshot(snapshot)))
          return
        setEditingSnapshotId(snapshot.id)
        insertComposerCommand({ kind: 'edit', snapshotId: snapshot.id }, getEditPrompt())
      },
      [handleSelectSnapshot, insertComposerCommand]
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
        return
      }
      activateSnapshot(activeSession)
    }

    const savePlan = useCallback(
      (id: string, layout?: PersistedLayout, nextGroups?: AiOrganizeSnapshot['groups']) => {
        const session = sessionsRef.current.find(item => item.id === activeSessionIdRef.current)
        if (!session || !session.snapshots.some(plan => plan.id === id)) return
        void commitSession(updatePlan(session, id, layout, nextGroups))
      },
      [commitSession]
    )

    const syncPreview = useCallback(
      (layout: PersistedLayout, id: string) => {
        const groups = draftGroups(layout)
        savePlan(id, layout, groups)
        if (id !== activeSnapshotIdRef.current) return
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
      },
      [savePlan]
    )
    const restorePreview = useCallback(
      (snapshotId: string, layout: PersistedLayout) => {
        const session = sessionsRef.current.find(item => item.id === activeSessionIdRef.current)
        const previous = session?.snapshots.find(item => item.id === snapshotId)
        if (!session || !previous) return
        const restored = updatePlan(
          { ...session, activeSnapshotId: snapshotId },
          snapshotId,
          layout
        )
        activateSnapshot(
          restored,
          restored.snapshots.find(plan => plan.id === snapshotId)
        )
        void commitSession(restored)
      },
      [activateSnapshot, commitSession]
    )
    const persistCurrentPreview = (nextGroups: EditableGroup[]) => {
      if (!activeSnapshotId) return
      const layout = currentLayout ? editCardLayout(currentLayout, groups, nextGroups) : undefined
      savePlan(activeSnapshotId, layout, toAiGroups(nextGroups))
    }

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
      canWrite,
      runAssistant,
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
      useCallback(
        (item: QueuedPrompt) =>
          run(item.prompt, Boolean(item.command), undefined, undefined, item.scope),
        [run]
      )
    )
    useEffect(() => {
      clearQueuedPrompts()
    }, [activeSessionId, clearQueuedPrompts])

    const handleNewSession = useCallback(() => {
      if (!canWrite()) return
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
      setComposerValue('')
      setComposerCommand(null)
      setError(null)
      setPhase('idle')
      resetExecution()
      setHistoryExpanded(false)
    }, [resetExecution, canWrite])

    useEffect(() => {
      if (!open) return
      return () => {
        setGroups([])
        sessionsRef.current = []
        activeSessionIdRef.current = null
        activeSnapshotIdRef.current = null
        setSessions([])
        setActiveSessionId(null)
        setActiveSnapshotId(null)
        setEditingSnapshotId(null)
        setSessionSaveError(null)
        setComposerValue('')
        setComposerCommand(null)
        setPresetsExpanded(false)
      }
    }, [open])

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
      if (!currentLayout || !activeSnapshotId) return
      try {
        savePlan(
          activeSnapshotId,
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
        planNumber: currentSnapshot?.planNumber,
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
        currentSnapshot?.planNumber,
      ]
    )

    const localCommand = useCallback(
      (text: string) => {
        if (text === '/usage' || text === '/memory') {
          setInspector(text === '/usage' ? 'usage' : 'memory')
          return true
        }
        if (text === '/usage settings' && activeSession) {
          void openUsageSettings(activeSession.id).catch(conversation.error)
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
        conversation,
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
        if (!sessionsLoaded || selecting || phase === 'applying') return
        if (localCommand(normalizedPrompt)) {
          setComposerValue('')
          return
        }
        if (!command && !conversation.accepts(normalizedPrompt)) return
        if (
          !enqueuePrompt({
            id: createAiOrganizeId('queued-prompt'),
            scope: conversation.get().selection,
            prompt: normalizedPrompt || getEditPrompt(),
            command: command ?? undefined,
            label,
          })
        ) {
          toast.info(translate('队列已满，最多排队 10 条消息。'))
          return
        }
        scrollToBottom()
        setComposerValue('')
        setComposerCommand(null)
      },
      [
        composerCommand,
        conversation,
        enqueuePrompt,
        phase,
        selecting,
        sessionsLoaded,
        toast,
        localCommand,
        scrollToBottom,
      ]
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
      selectionRef.current++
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
        if(conversation.independentBlocked())throw new Error(english?'Read-only or backup required. Legacy layouts cannot be applied.':'仅建议或需要先备份，无法应用旧版布局。')
        if (!version) throw new Error(translate('该方案没有布局版本，请重新生成。'))
        const { groups: aiGroups, layout } = await invoke<{
          groups: typeof draft.groups
          layout: PersistedLayout
        }>('ai_layout_request', {
          action: 'commit',
          input: { version, previewId },
        })
        if (activeSnapshotId) savePlan(activeSnapshotId, layout)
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

    const { apply, reveal, previewReady } = useAiLaunchpadPreview(
      phase,
      activeSnapshotId,
      draft,
      handleApply,
      exitPreview,
      selecting
    )

    useAiOrganizeRunState(
      phase,
      Number(Boolean(currentLayout)) + applicableGroups.length + (websiteAdditions?.length ?? 0),
      onRunStateChange,
      { snapshots: activeSnapshots, activeId: activeSnapshotId, selecting, previewReady }
    )

    useImperativeHandle(
      ref,
      () => ({
        applyPreview: apply,
        showPreview: (id: string) => {
          if (id === activeSnapshotId) return reveal()
          const plan = activeSnapshots.find(snapshot => snapshot.id === id)
          if (plan) void handleSelectSnapshot(plan)
        },
      }),
      [activeSnapshotId, activeSnapshots, apply, handleSelectSnapshot, reveal]
    )

    if (!open || !visible) return null
    return (
      <div className="relative h-full w-full">
        <section
          aria-label={text('AI 助手')}
          className="flex h-full w-full flex-col overflow-hidden"
        >
          <WindowTitlebar frame={frame}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Bot aria-hidden="true" className="accent-foreground size-5 shrink-0" />
              <h1 className="shrink-0 text-sm font-medium">{text('AI 助手')}</h1>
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
              {failure && (
                <div
                  role="alert"
                  className="mt-2 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-200"
                >
                  {startupMessage(failure, english)}
                  <button type="button" className="shrink-0 underline" onClick={retry}>
                    {english ? 'Retry' : '重试'}
                  </button>
                </div>
              )}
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
                    tabIndex={0}
                    aria-label={translate('对话记录')}
                    data-app-context-menu-trigger="true"
                    onContextMenu={event => {
                      if (!hasTranscriptSelection(event.currentTarget)) event.preventDefault()
                    }}
                    className={`min-h-0 min-w-0 flex-1 select-text overflow-y-auto [overflow-anchor:none] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring py-4 [&_button]:select-none [&_summary]:select-none ${activeSession?.messages.length ? 'pr-10' : 'pr-4'}`}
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
                                  selecting={selecting}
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
                    followRef={followRef}
                  />
                )}
              </div>

              <div className="relative shrink-0 pb-3 pt-1">
                <AiScrollToBottomButton show={showScrollToBottom} onClick={scrollToBottom} />
                {phase === 'loading' && <AiTaskStatus reply={reply} elapsedMs={elapsedMs} />}
                <Assistant
                  controller={conversation}
                  composer={composerValue}
                  setComposer={setComposerValue}
                  home={!activeSession?.messages.length}
                  legacy={
                    !!activeSnapshotId || !sessionsLoaded || selecting || phase === 'applying'
                  }
                  provider={aiConfig?.provider}
                />
                <AiOrganizeComposer
                  conversation={conversation}
                  phase={phase}
                  sessionsLoaded={sessionsLoaded && !selecting}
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
