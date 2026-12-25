# 设置效果接线（仅可信宿主）

## W08 / B2 实际窗口

```ts
// conversation/consumers.ts：替换原监听的参数，不再注册第二个应答器。
const base = mainConsumers(useIconStore.getState, preview, () => active)
const offValues = listenAssistantConsumers(extendMainConsumers(base, () => active && !preview()))

// conversation/controller.ts：每个设置基线、调用者和授权代单独创建，不能用模块单例。
const host = createDesktopSettingsHost(assistantConsumers, {
  ...version, scopeId,
  current: () => grantIsCurrent() ? {
    ...liveSettingsVersion(), scopeId: liveScopeId(), authorized: localPreparedChoices(),
    allowOriginal: hasExplicitOriginalGrant(),
  } : null,
})
// 只有用户明确选择读取本机原图才 await host.requestOriginal()；不选则不调用。
const settings = await host.observe(keys) // fresh() 也调用同一个 host.observe(keys)
const approvalPort = host.port           // approval.ts 的 port
const previewOptions = { image: host.image } // W10 本机合成，不能作为工具、日志或模型上下文
// 作用域撤销、切换调用者、清除可撤销记录时 host.dispose()；失效后不可复用。
```

- 导入 `effects/main.ts` 的 `extendMainConsumers`、`effects/wallpaperHost.ts` 的 `createDesktopSettingsHost`。`scopeId` 必须包含调用者、任务和资源授权代；`current()` 同步重新查授权，`authorized: []` 仍支持打包壁纸和清除。预览和提交用同一解析器；原图仅压缩后进入临时绑定，旧图保留在该作用域用于回滚而不是重新选择。只在本机比较已安装图像及来源的摘要，不转发摘要、原图、路径或来源标题。变更授权代或重启后不再持有旧私有图片时要求本人处理，不能猜测恢复。
- 主窗口已挂接真实入口渲染值、启动时焦点策略和取色策略。`main.ts` 校验正式 DOM、当前语言及已安装的外观，预览不覆盖正式记录。抽屉/隐藏入口只是开关，不读取隐藏内容；设置子组件只收到键名失效通知，等编辑结束后按本地已批准值刷新，不反向保存。语言复用 i18n 事件。`get_drag_out_hide_policy()` 只解析下次拖出的实际策略，不开始拖动。自动取色依赖当前策略和可用本机提取色，不会后台抓图。
- `labels.ts` 的 `consumerTiming` 供 W08/B2 展示条件。缺实际消费者时标为不可用，禁止先写后查；无背景时模糊和遮罩、无主题色时选中前景不可直接核实。`iconManagerViewMode` 由图标库的 `useIconViewMode` 和 `desktopEffectsPort` 自动接入，使用独立的 `desktopgo.settings.icon-manager-view.v1` 通道，仅返回实例标识和已提交的列表/网格状态，不由主窗口应答；编辑中、关闭或重挂载后不可用，请展示 `consumerTiming.iconManagerViewMode` 引导重新打开面板并创建新快照。外观面板订阅 `themeMode`，等本地编辑结束后调用已有 `applyTheme`，不回写。`windowStyle` 目前只有默认值。图标七项及 `themeMode` 委托 W08 的 `base`。保留以下底层端口供其他可信页面复用。

- W04：`desktopEffectsPort(consumers)` 复用 Tauri 命令和设置存储。`observeSettings(port, allowedKeys, version)` 只读，无迁移。只传授权字段；`version` 是设置版本，不是方案编辑次数。文件行为 L4 与内部引导不进执行器，交给本人在原界面处理。壁纸另传同一作用域的 `bindings.snapshot().wallpapers`、原始本地图片和版本，不把原图写入方案或工具结果。
- W11：`consumers.effective(key)` 读挂载中的消费端（不是再读配置），无法确定返回空；`refresh(keys)` 等待启动台、设置页等消费端完成同步。明确需要重启的消费端提供 `restartRequired`，禁止自动重启。系统服务由适配器直接回读。主窗口不存在时窗口大小标记待下次打开，测量不确定时不能冒充已生效。
- W02：按一次可信操作创建 `bridge = createPlanEffectAuthority(host.authority)`；把 `bridge.authority` 传给 `PlanHost.authority`，原授权源仍负责逐条匹配与消费，不能向模型暴露。用可信记录中选中的设置差异和 `row.receipts` 调 `createSettingsEffects(port, bridge.effects, selected, row.receipts)`，返回 `executor` 接 `PlanHost.settings`。保留 W04 的 `atomicGroups`、`separateConfirmations`。`resolve` 除原有版本、资源与作用域检查外，提交/撤销分别调用 `check(diff, direction)`，返回 `settings.apply`、相同风险和 `[diff.key]`。完整确认、交换与逆序撤销示例见 `desktop.test.js`。
- `inspect(diff, undo, provenWriter)` 只回读。恢复时由宿主核对中断写者已停止、授权记录、原始调用与回执；没有写者关联证据不得传 `provenWriter=true`。重启后失效的壁纸句柄须人工重新授权。W02 只保存脱敏结果与回执；未知、无注册和配置值不能互相替代。请原样转发 `inspect` 和 `compensate` 的结果；原快捷键未注册时，W02 只接受 `actual: null` 且带有回读证明 `unregistered: {key, saved}` 的恢复结果。
- W08：快捷键异常时重新读 `port.read(shortcuts)`，传给 `ShortcutRecovery` 的 `live`，`language` 为 `zh` 或 `en`，词条见 `labels.ts`。用户点击才调用原有 `openShortcutSettings`，另可从托盘进入。`get_shortcut_pair()`、`replace_shortcut_pair({expected,next})` 均按启动台、搜索顺序传两项 `{saved:string,active:string|null}`；前者返回两项，后者成功无返回值，失败也须重新读取。锁只串行化本应用注册流程，交换期间系统仍可能分配已释放的组合。`get_launch_on_startup_access()` 返回 Windows 发行版 `read-write`、调试版 `read-only` 或其他系统 null，实际启用值仍由 `get_launch_on_startup_enabled()` 回读。`get_window_persistent_enabled()` 返回布尔值，`get_file_dialog_search_enabled()` 为布尔值或 null，`get_live_window_mode()` 为大小档位、`closed` 或 null。
