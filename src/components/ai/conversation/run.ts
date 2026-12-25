import { withConnectionUsage } from '../../settings/aiUsage/ready'
import { settingsText } from '../../settings/aiUsage/messages'
import { runPi } from '../piRuntime'
import type { PiRun } from '../piAgent'
import type { Conversation } from './controller'
import type { Selection } from './scope'
import { legacyEdit } from './legacy'

export type RunAssistant = (
  input: PiRun,
  controller: AbortController,
  selection?: Selection
) => ReturnType<typeof runPi>
export function runner(
  chat: Conversation,
  english: boolean,
  feedback: Parameters<typeof withConnectionUsage>[2]
): RunAssistant {
  return (input, controller, selection = chat.get().selection) =>
    withConnectionUsage(
      async sink => {
        const message = input.messages[input.messages.length - 1]
        const turn = await chat.begin(
          input.sessionId!,
          input.requestId,
          controller,
          selection,
          message.content,
          english
        )
        let complete = false
        try {
          const legacy =
            input.requireGroups &&
            input.draft &&
            selection.choice.kind === 'chat' &&
            !selection.product &&
            !selection.backup &&
            !/备份|back\s*up/i.test(message.content) &&
            !selection.suggest
              ? await legacyEdit(
                  input,
                  () =>
                    !controller.signal.aborted &&
                    chat.get().selection.generation === selection.generation &&
                    !chat.get().pending
                )
              : undefined
          const remember = chat.memory.bind(
            turn.runtime,
            message.content,
            input.config.apiKey,
            JSON.stringify([input.config.provider, input.config.baseUrl, input.config.model]),
            turn.historyIds
          )
          let tools = false
          const result = await runPi(
            {
              ...input,
              taskType: legacy ? 'layout' : turn.taskType,
              runtime: legacy ?? turn.runtime,
              onControl: turn.onControl,
              // Scope changes do not relabel old chat history, tool traces or preferences.
              frequent: [],
              summary: undefined,
              messages: [message],
              draft: legacy ? input.draft : undefined,
              snapshotId: legacy ? input.snapshotId : undefined,
              requireGroups: !!legacy,
              onUsage: event => sink.record({ ...event, taskId: input.requestId }),
              onEvent: event => {
                if (event.kind === 'result') tools = true
                if (event.kind === 'result')
                  chat.update({
                    progress: event.capabilityId,
                    ...(event.reason ? { error: event.reason } : {}),
                  })
              },
            },
            controller
          )
          complete = !result.warning
          if (complete && !controller.signal.aborted && !legacy && !tools && !selection.web)
            remember(result.content)
          else chat.memory.clear()
          return result
        } finally {
          await turn.finish(complete)
        }
      },
      settingsText(english),
      feedback
    )
}
