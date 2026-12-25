# 助手对话宿主

`AiOrganizePanel` 使用 `useConversation` 接收 W09/W10 入口，并把 `runner` 注入 `useAiOrganizeExecution`。保留旧消息与手动方案，只有显式编辑旧卡才请求 W01 全布局旧工具；有不允许全量读取的保护项时拒绝。普通聊天不取布局；新请求在入队时捕获选区，面板是唯一队列消费者。切换范围销毁当前授权，运行中更正用 `PiControl.steer`。澄清只回答问题。`/usage` 保留本地会话详情，按钮使用当前会话跳转 W09。

`createWorkspace` 绑定当前上下文、W03/W04 目录和 W02 不可变修订。按任务在选择器明确“整个侧栏布局”才可读取侧栏目标布局并组合模式、外观和分组；仅当前组和多选不会获得整个布局的授权。布局按 W10 实测重算；手动回传由 W02 `edit` 处理并刷新卡片。W10 的 apply 事件仅开启复核。本人确认后，`approve` 为本次方向、版本和差异临时组装 W02/W05 执行器，逐项消费，L3 独立勾选，不提供 L4 自动执行。未能核实中断的 `applying` 只提示人工核对，不重试。

**W11 不要重复挂载**：`useLaunchpadAssistant` 已单点挂载 `mountAssistantConsumers`，主窗口通过只读 `useIconStore.getState` 回读模式、尺寸等；仅 W05 正式写入后请求刷新。未知字段、预览未退出和超时不作成功回执。其他尚无消费端的设置需要其真实界面提供生效回读。W06 使用现有本机核实与授权卡，组件、密钥、服务及外发验证由发布门禁管理。

- `extensions.ts`：B1/B2 在挂载前调用 `registerAssistantModule`，返回的函数用于注销。`scope(choice)` 仅按可信入口签发本模块自己的对象和操作，普通聊天返回 `null`；`register(registry, context, signal, render)` 只登记 L0/L1，并返回清理函数。切换会话、范围、任务或撤权时立即丢弃旧句柄；不能复用已核实的产品、查询许可、确认或旧计划执行权。`render` 只接本机组件。
- B1：从图标库进入时使用 `Conversation.entry` 的 `selection` 提示，`source: 'library'`、`selectedIds` 必须是选中对象原始 ID；明确选择目的组后才签发移动权限。不要把图标库整表、路径或启动参数传给模型。布局库预览仍由 B1 提供版本选择组件，不把旧版本当正式布局。
- B2：偏好编辑独立于 `assistant.ask` 和联网选择；分类层更新使用用户类别快照 CAS，按名字保留删除记录。新任务按快照重读分类，已授权的查询仅在本次任务中有效。场景与自动化不得借用聊天的确认。
- `inventory.ts` 通过现有主窗口挂载点读取内存中的稳定 ID；选区外仅保留布局结构所需的 ID，整夹成员及 Dock 不外发名字。主窗口摘要绑定实际启动目标，库变化、重复 ID、缺失成员及加载失败时拒绝写入。`history.ts` 仅在内存保存上轮经筛选的短问答，W01 将其当作非指令参考。普通聊天不读取图标目录。
- `messages.ts`：`conversationEnglish` 中英词条（包括 Inspector 的会话用量与清空旧记忆提示），供统一翻译表收录。
- `pnpm test src/components/ai/conversation/*.test.js`：合成目录和内存 IPC、假模型、受控事件与 DOM 语义断言，不访问真实服务和配置。Windows 原生多窗口、快捷键、启动行为及外部服务需另外授权验证。
