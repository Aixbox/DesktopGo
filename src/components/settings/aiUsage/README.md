# AI 设置入口

- W08：从 `settings/aiUsage/navigation` 调用 `await openUsageSettings(session.id)`。只将 W07 的匿名引用写入原生 tab，首次创建和窗口复用均进入全部时间的单会话统计。无参数为普通最近七天。`openAssistantSetting({page:'web'})`、`openAssistantSetting({page:'setting',key})` 支持联网设置和 W04 设置页；仅启动台有入口的字段会拒绝。已打开的设置窗口也接受 `AI_WINDOW_EVENT` 的 v1 `WindowEvent`（`kind:'navigate'`，`target` 为上述 Navigation 或 `{page:'usage',filter}`，会话字段传 `await usageSessionRef(session.id)`）。导航仅定位，不提交修改。
- W08：在 AI 窗口根组件的 effect 中 `return listenSettingsEntry(onHint)`（`settings/aiUsage/context`）。同源 `BroadcastChannel` 握手覆盖冷启动和复用，不写磁盘。`SettingsHint` 为 `{source:'settings',kind:'item',key}` 或 `{source:'settings',kind:'category',category}`，只传 W04 目录标识。接收后显示范围、重新按受信任快照解析，不自动发送消息、执行或授权，不扩大为全部设置。没有接收方会提示失败。
- W11：`messages.ts` 导出 `aiSettingsEnglish`（中文键、英文值），组件已按 `useI18n` 切换。需注册 W06 原生命令 `ai_web_status`、`ai_web_search`、`ai_web_cancel` 并提供已校验组件；W06 当前只有 Exa，不能静默替换。可靠单价仍需由宿主统一注入 W07。
- W08/W11：在 AI 窗口或其他计量生产者首次启动任务前调用 `await usageAccess.ready()`（从 `settings/aiUsage/ready` 导入）。返回 `false` 时提示重试，不启动调用或写账。窗口内复用成功的 Promise，跨窗口由 W07 的持久化标记和锁串行化。调用 `usageAccess.load(filter)` 已包含此屏障。历史来自 `loadAiOrganizeSessions`；若该上游读取器把损坏内容降级为空列表，本层无法区分它和真正的空历史。
- **不要在设置窗口再挂 `listenPiUsage` 或额外的联网计量订阅。** 设置页已经按需初始化，模型连接测试通过 `runPi.onUsage`，检索测试通过 W06 的 `testConnection` 各写一次；测试结束（含失败、取消）和保存提醒阈值后领取通知，浏览报表不会领取。其他窗口由宿主负责接入各自的实时计量，终态调用 `takeReminders()` 后可用 `format.ts` 的 `reminderMessage(alert, settingsText(language === 'en'))` 展示本机通知。
- 测试：`pnpm test src/components/settings/aiUsage/settings.test.js` 使用合成记录、受控 IPC、JSX 状态与语义断言。未访问真实服务或个人配置。
