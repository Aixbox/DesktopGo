# 产品助手接线与验收（B2）

`conversation/Assistant` 在已有 AI 窗口的 `ToastProvider` 内挂一次 `Products`。用户选择本机任务后才加载对应范围；`conversation/controller.localProduct` 不调用模型，聊天 `begin` 用同一 `prepare → prepareProduct → attachProduct → createWorkspace.bind`，不复用上一次工具句柄。普通“仅聊天”不授权查询本地文件、读取布局或查看模型。`Products` 依赖 W09 成功载入会话，W07 `usageAccess.ready()` 在聊天和可选图片发送前分别复核。`Launchpad` 只有一个 `AutomationHost`，与布局库、预览、编辑和搜索互斥；不再挂第二个设置或布局消费者。

## 路由 / C4

下列是内置路径和可复用边界，**不是 CLI 已实现的声明**。唯一外部入口是 DesktopGo CLI。各调用者重建 W00 `OperationContext/Authority`，只授权本次操作及目标，版本 1；不能复用 AI 窗口任务、身份、WebView 事件、私人状态、选择、确认、令牌或执行器。`task.ts` 的 `ProductTask` 是受信窗口生命周期对象，不序列化、不交给工具。

- HELP-01：`local.registerHelp` 将 `help.search` / `help.diagnose` 绑定至随包同版本资料、固定探针和只读证据，目标 `help`。`HelpCard` 本机跳转 `navigation.locate`，`Settings` 用固定 `productTarget` 定位。CLI 复用 `help` 的无私人资料函数，不能替用户导航。
- APP-01：`search.registerSearchCapabilities` 的 `search.preferences` / `search.local` / `search.plan`；仅真实成功的公开草稿由 `task.result` 调 `toSearchPlan`，`includeFoldersInMatch` 不单独授权。`search.save` 走 W02 事务与回读、可重开撤销；`search.open` 必须在本机列表选择、L3 独立确认、原生复查投票，CLI 不收文件路径、查询结果或票据。原生专用检索过滤隐藏库与系统隐藏路径，按可见结果分页；`totalResults` 是至当前页和一个可见前瞻的下界，不是原始总数。
- OPS-01：`backup.status` 只返回范围和状态。`assistant.review.backup` 仅指向本机。`BackupPanel → SettingsGuide` 可由本人创建/校验，恢复与重启仍属原生窗口。要求先备份时在 `PlanRecord.backupRequired` 固定并沿修订保留；使用 `backup/gate.pinBackup` 追加限制。W08 两侧申请仅进入复核；`approve` 清预览后定向通知设置窗口，后者重读同任务、版本和差异，由本人批准并调用 `flow.verify('create')`。只有本次成功回执才发起 W02 `confirm`。`PlanHost.consumeBackup` 仅由可信宿主提供且一次性绑定核销；缺失即拒绝。CLI 若无等价可信本人交互不能提交带锁方案。不得把批准放入 CLI 参数，或把普通 ZIP 成功事件当作此票据。
- OPS-02：`local.modelDesk` 只向 Pi 注册 `product.version` / `product.models` 和本机引导 `assistant.review.models`。`ModelUpdateCard` 本机主动检查、快照、单次个人核销、`product.switchModel` L3 / `product.installUpdate` L4 各自批准；配置凭据和候选仅留在本地。CLI 不可直接转发整个内部 registry。
- Skills：`skills.search/load/preview` 需要技能引用、当前选区和 W03 能力；W06 另行勾选和批准。`group.plan` 使用明确侧栏选区和预留组，`layout.arrange` 使用当前容器；无权限、未查证、跳过都不是已完成。W02 审批与技能保存分开。
- PRO-01：`scenes.createScenes` 绑定同一 W05 端口、双模式本机目录与 W10 测量；`scene.list/compare/preview/save/copy` 只有查询、预览和命名请求。`ScenarioManager` 本人审批后由 `createScenarioService.confirm` 调 W02、W05、`search.save` 及场景规则执行器。每次核对 `scenarioImpacts` 与保护策略；撤销只处理本次影响。`scenarioPreference` 为布局任务提供分组默认值，不修改授权。
- MEM-01：`preferences.query/plan` 按主题，`PreferenceEditor` 与原有记忆在 `/memory` 并列，原生核销后才生效。AUTO-01：`assistant.review.automation` 只是本机入口；`AutomationManager` 保存独立授权，主窗口定时与变更处理、停用、撤销和记录均用 D1，不从聊天授予权限。
- VIS-01：`assistant.review.visual` 仅本机引导；`visual.createVisual` 绑定当前本地壁纸、配置与失效事件，`WallpaperThemeCard` 明确授权才允许一次视觉发送，W07 按请求序列化迟到计量；建议经 `settings.plan` 进入 W02。不得将图片、来源、路径或视觉接口作为外部参数。

## W11

`product/coverage.ts` 导出 `productCoverage`、`productMessages`，保留各模块原始结构；实际 Pi/CLI 可见性以上述边界为准。本机入口标签采用中英双语，业务卡片使用独立词条。`pnpm test src/components/ai/product/integration.test.js` 在内存中编译生产控制器，用假 Pi、内存 IPC、合成库、窗口与批准替身，不涉及真实联网、用户配置或启动程序。配合各模块 `*.test.js`、`cargo test --manifest-path src-tauri/Cargo.toml assistant_search_visibility`。真机焦点、文件选择/恢复、跨窗口时序、安装与模型服务、Everything 和实际授权外发另验。
