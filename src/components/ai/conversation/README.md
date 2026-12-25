# 助手对话宿主

**长期保护接线（B2/C1）**：`preferences/layoutImpacts.changedLayoutImpacts` 只接受可信布局对，返回实际被更改的对象与主题（含固定栏、热区、文件夹成员和组件）；场景仍使用校验方案类型和目标集的 `scenarios/layoutImpacts.layoutImpacts`。`conversation/impacts` 提供 `layoutIndex`、`settingImpact`、`planImpacts`，取代原通用 `impact(id)`。新能力需登记真实主题，不能由模型传入主题，未分类操作拒绝。`approval.approve` 为本次 W02 核销注入 `PlanHost.beforeWrite`；布局队列已在基线读取后复核，设置端保留受控端口检查。独立动作执行器的 `apply/compensate` 必须转发第三个本机回调，在异步审批、锁等待、对象重读之后、首次写入前 `await beforeWrite?.()`；守卫不可放入工具参数、日志或 IPC。操作已执行后才出错不能当作写前拒绝。策略变更必须新建基线，补偿受阻需人工检查。回归见 `protectionFlow.js`。

`AiOrganizePanel` 使用 `useConversation` 接收 W09/W10 入口，并把 `runner` 注入 `useAiOrganizeExecution`。保留旧消息与手动方案，只有显式编辑旧卡才请求 W01 全布局旧工具；有不允许全量读取的保护项时拒绝。普通聊天不取布局；新请求在入队时捕获选区，面板是唯一队列消费者。切换范围销毁当前授权，运行中更正用 `PiControl.steer`。澄清只回答问题。`/usage` 保留本地会话详情，按钮使用当前会话跳转 W09。

`createWorkspace` 绑定当前上下文、W03/W04 目录和 W02 不可变修订。按任务在选择器明确“整个侧栏布局”才可读取侧栏目标布局并组合模式、外观和分组；仅当前组和多选不会获得整个布局的授权。布局按 W10 实测重算；手动回传由 W02 `edit` 处理并刷新卡片。W10 的 apply 事件仅开启复核。本人确认后，`approve` 为本次方向、版本和差异临时组装 W02/W05 执行器，逐项消费，L3 独立勾选，不提供 L4 自动执行。未能核实中断的 `applying` 只提示人工核对，不重试。

**W11 不要重复挂载**：`useLaunchpadAssistant` 已单点挂载 `mountAssistantConsumers`，主窗口通过只读 `useIconStore.getState` 回读模式、尺寸等；仅 W05 正式写入后请求刷新。未知字段、预览未退出和超时不作成功回执。其他尚无消费端的设置需要其真实界面提供生效回读。W06 使用现有本机核实与授权卡，组件、密钥、服务及外发验证由发布门禁管理。

- `extensions.ts`：B1/B2 在挂载前调用 `registerAssistantModule`，返回的函数用于注销。`scope(choice)` 仅按可信入口签发本模块自己的对象和操作，普通聊天返回 `null`；`register(registry, context, signal, render)` 只登记 L0/L1，并返回清理函数。切换会话、范围、任务或撤权时立即丢弃旧句柄；不能复用已核实的产品、查询许可、确认或旧计划执行权。`render` 只接本机组件。
- B1：`sendResourceEntry` / `listenResourceEntry` 只传入口提示。图标库 `resources` 绑定当前筛选勾选的可见 ID 和本地库版本；`versions` 绑定布局库的 ID、模式和版本修订。选择布局整理、全局分类、替换固定栏和本机原图须分别操作。普通聊天不访问库。`taskInventory`、`prepareResources`、`attachResources` 在 `controller.ts` 中按任务运行，`workspace.ts` 在整个布局范围挂载组件；无需再注册。预览不执行，W02 仅按独立方案路由 `services.ports(plan)`。草稿的临时授权失效后须重新生成；应用历史按实际回执撤销。
- B2/C1：复用 `createDesktopSettingsHost` 的同一 `observe`、`image`、`port` 和 `available`，不要新挂主窗口监听器；`afterPreview(extendMainConsumers(...))` 只在正式视图回读。原图授权与私有回滚句柄均不跨任务。W11 从 `resourceCoverage.ts` 获取 `resourceCoverage`、`resourceMessages`（各上游词条和覆盖表保持原格式），消费者时机见 `effects/labels.ts`。
- C4：仅 DesktopGo CLI 可用自身认证的 W00 registry 挂载同一批只读/草稿操作，绝不可复用 W08 的 `callerId`、`scopeAuthority`、界面授权或执行器。`resources.icons.audit` 由可信宿主传真实可见 ID 给 `scanIconAudit` / `pageIconAudit`。A2～A5 见各模块 README 与 `registerWidgetCapabilities`。需要本机文件句柄、PIN、敏感参数或本人确认时引导回本机。原生 PIN 授权仅支持 main/settings，`openPersonalPicker` 只将可见 ID 发送到设置页，`PersonalVisibility` 在本机另建任务并核销 L4，不回传隐藏 ID、令牌或结果。设置页手动删除独立使用 `managerDeletion.ts` 的双读摘要，绝不注册给模型或 CLI。
- `resourceFlow.js` 由 `host.test.js` 运行，覆盖合成 IPC、W01 发现、按项审批、批量重取基线、分类、组件、双向布局预览与撤销。未测试真实 Windows 窗口焦点、原生文件对话框、PIN 和实际文件系统。
- B2：偏好编辑独立于 `assistant.ask` 和联网选择；分类层更新使用用户类别快照 CAS，按名字保留删除记录。新任务按快照重读分类，已授权的查询仅在本次任务中有效。场景与自动化不得借用聊天的确认。
- `inventory.ts` 通过现有主窗口挂载点读取内存中的稳定 ID；选区外仅保留布局结构所需的 ID，整夹成员及 Dock 不外发名字。主窗口摘要绑定实际启动目标，库变化、重复 ID、缺失成员及加载失败时拒绝写入。`history.ts` 仅在内存保存上轮经筛选的短问答，W01 将其当作非指令参考。普通聊天不读取图标目录。
- `messages.ts`：`conversationEnglish` 中英词条（包括 Inspector 的会话用量与清空旧记忆提示），供统一翻译表收录。
- `pnpm test src/components/ai/conversation/*.test.js`：合成目录和内存 IPC、假模型、受控事件与 DOM 语义断言，不访问真实服务和配置。Windows 原生多窗口、快捷键、启动行为及外部服务需另外授权验证。
