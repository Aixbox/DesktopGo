# Pi 运行时接线

`piRuntime.ts` 是应用内入口，不是对外协议。复用 `contracts/index.ts` 的 `Authority`、`OperationContext` 和 `Capability`。在应用启动时创建一次宿主，注销模块时调用 `register` 返回的移除函数。示意（参数来自各业务模块）：

```ts
import {createPiHost, listenPiRuntime, listenPiUsage, piControl, runPi} from '../piRuntime'

const host = createPiHost(authority)
const remove = host.register(sidebarPreview)
const offChat = listenPiRuntime(event => chat.receive(event))
const offUsage = listenPiUsage(event => usage.record(event))
const runtime = host.bind(context, {
  budget: (kind, id) => limits.allow(kind, id),
  restrict: narrowed => plans.invalidateUnapproved(narrowed),
  references: narrowed => knowledge.publicExcerpts(narrowed),
})
await runPi({...input, runtime, taskType: 'layout', queuedIds: alreadyOwnedByChat})
```

- `context` 必须由本地可信入口解析，绑定调用方、任务、会话、基线、授权版本、操作与所有涉及对象。`Authority.current` 同步检查现状；发现阶段用空目标查询操作级可见性，不消费授权。`resolve` 返回所有涉及 ID，`execute` 仍须在业务边界复核对象、权限、版本及 `signal`，仅返回公开字段。`register`、`registry.list/validate/execute` 可给 B1/B2 和 DesktopGo CLI 的本地适配层复用；CLI 必须由宿主固定 `source: 'cli'` 和可信确认引用。不要把宿主、授权、任意脚本或 IPC 暴露为模型工具。Pi 仅呈现 L0/L1，L2+ 由独立方案流程办理，不接受模型传来的确认。W06 仅登记经独立授权的对象引用检索；不要把搜索词、原始响应、设置存储或调用凭据放在参数/结果中。
- 旧布局工具沿用工具名作为操作 ID；它们可能重排整个布局，范围不完整时拒绝，不使用过滤后的局部副本覆盖整体。小范围任务注册对应的局部业务能力。未传 `runtime` 是原有本机聊天兼容路径，不挂载其他模块。显式 `taskType: 'chat'` 不加载旧布局工具。`discover_tools` 按别名、用途或 ID 分页，返回下一步工具名；精简模式只保留当页和必要基础工具。`budget` 在每次请求发送（包括重试）及工具调用前检查，拒绝时不执行。
### W08：同范围多轮衔接

用户明确继续当前方案时，宿主从可信本地状态取出**原始**操作上下文、已确认的用户限制、当前未应用版本及其完整对象集合，禁止用本轮上下文给旧历史重新标记范围。仅在需要延续的本轮传入句柄和明确的非 `chat` 任务类型。示例：

```ts
const continuation = host.remember(previousContext, {
  readOperation: 'get_current_draft', version: 1, targetIds: draftObjectIds,
  constraints: ['游戏分组保留原有成员'], plan: {planId, revision},
})
const runtime = host.bind(nextContext, {continuation})
await runPi({...input, runtime, taskType: 'layout'})
```

`readOperation` 必须是该范围当前获准的 L0 读取能力（也可用已注册的业务读取能力）；只复核权限，不调用读取工具。会话、调用方、来源、模式、容器、选择、锁定、完整范围、基线和授权版本均须一致，用户任务 ID 可以不同。准备请求和真实发送时分别复核。仅投影 `PlanRef` 和至多 8 条单行限制（每条不超过 180 字、合计不超过 600 字），不带原始对话、工具结果、批准、方案正文或自动授权。切换版本、清除历史或撤权时调用 `continuation.forget()`；运行中撤权仍须调用 `piControl(requestId)?.revoke()` 中断。句柄仅限当前宿主内存，重新打开窗口后必须重新验证，不能从聊天记录反序列化恢复。缺少句柄、类型未指定或普通聊天时不注入；运行中纠偏和独立后续任务不沿用旧句柄。

### 事件和队列

- W08 在运行中用 `piControl(input.requestId)`，或使用 `input.onControl` 捕获句柄。`steer(messageId,text,excludeIds)` 只收窄范围，清空本轮旧布局草稿，并同步通知 `restrict` 使外部旧方案失效；不能撤回已发送请求。`followUp(messageId,text)` 复用本任务的授权，返回 true 后不要再送入聊天队列，已有队列 ID 传 `queuedIds`。`cancelQueued(messageId)` 取消未开始项，`clarify(question)` 发送业务澄清而非授权，`revoke()` 清空工具与排队并中止；`cancelPi(requestId)` 停止生成。跨窗口消息先经 W00 `createEventInbox` 按 `messageId` 去重。`listenPiRuntime` 事件：`progress:model` → `result`（工具结束及拒绝原因，可多轮）→ `progress:completed/failed/stopped`；`clarify` 和 `queue:queued/started/cancelled/steered` 随交互插入。原 `listenPi` 继续驱动文本和工具轨迹。
- W07 从 `listenPiUsage` 或单次 `onUsage` 接收 `task:running` → `model:running` → `model:终态` → `tool`（零到多个）→ … → `task:终态`。终态为 `completed/failed/cancelled`。同一任务按 `taskId`、同一次发送按 `requestId` 合并，运行中和终态的 `eventId` 不同；终态优先，不累加快照。预算拒绝不生成模型事件，实际重试使用新请求 ID。工具匿名 `toolCallId` 等于能力收到的 `ExecutionRequest.callId`，可与 W06 检索事件关联。不要从 `listenPi` 的累计 `usage` 或重放消息建账。任务与会话引用及 `taskType` 使用匿名稳定标识，不放提示词。
- `followUp` 真正出队时才结束上一计量任务并新建匿名任务（`taskType: 'follow-up'`），W08 的 `queue:started.usageTaskId` 对应 W07 新任务，原 `taskId` 继续用于路由和授权。纠偏、工具多轮、未执行即取消的队列项不另建任务。
- Chat Completions、Responses 和 Anthropic 以实际传输的完整 SSE 帧为计量来源，每次发送独立解析，单帧上限 64 KiB。只交付明确上报的计数（含零），取消或失败保留已收到的累计值；缺报、超限或无可靠来源时相应字段列入 `missing`。自定义非 HTTP `streamFn` 若没有提供 `meteredStream` 的可靠计数，字段均标缺失，不从 Pi 补零值推测费用。
