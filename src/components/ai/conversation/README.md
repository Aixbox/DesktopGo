# 助手对话宿主

`AiOrganizePanel` 使用 `useConversation` 接收 W09/W10 入口，并把 `runner` 注入 `useAiOrganizeExecution`。保留旧消息与手动方案，只有显式编辑旧卡才请求 W01 全布局旧工具；有不允许全量读取的保护项时拒绝。普通聊天不取布局；新请求在入队时捕获选区，面板是唯一队列消费者。切换范围销毁当前授权，运行中更正用 `PiControl.steer`。澄清只回答问题。`/usage` 保留本地会话详情，按钮使用当前会话跳转 W09。

`createWorkspace` 绑定当前上下文、W03/W04 目录和 W02 不可变修订。按任务在选择器明确“整个侧栏布局”才可读取侧栏目标布局并组合模式、外观和分组；仅当前组和多选不会获得整个布局的授权。布局按 W10 实测重算；手动回传由 W02 `edit` 处理并刷新卡片。W10 的 apply 事件仅开启复核。本人确认后，`approve` 为本次方向、版本和差异临时组装 W02/W05 执行器，逐项消费，L3 独立勾选，不提供 L4 自动执行。未能核实中断的 `applying` 只提示人工核对，不重试。

**W11 不要重复挂载**：`useLaunchpadAssistant` 已单点挂载 `mountAssistantConsumers`，主窗口通过只读 `useIconStore.getState` 回读模式、尺寸等；仅 W05 正式写入后请求刷新。未知字段、预览未退出和超时不作成功回执。其他尚无消费端的设置需要其真实界面提供生效回读。W06 使用现有本机核实与授权卡，组件、密钥、服务及外发验证由发布门禁管理。

- `extensions.ts`：B1/B2 等可信宿主可在挂载前用 `registerAssistantModule` 注册本地入口、明确范围与模块工具，销毁时调用返回函数。`signal` 撤销时清理，`render` 只接本机组件，不向模型暴露写入和登记接口。
- `messages.ts`：`conversationEnglish` 中英词条（包括 Inspector 的会话用量与清空旧记忆提示），供统一翻译表收录。
- `pnpm test src/components/ai/conversation/*.test.js`：合成目录和内存 IPC、假模型、受控事件与 DOM 语义断言，不访问真实服务和配置。Windows 原生多窗口、快捷键、启动行为及外部服务需另外授权验证。
