# VIS-01 / SAFE-02 · B2、W04 接线

- B2 在 `ai` 或 `settings` 窗口的受信任选择事件中调用 `selectWallpaper(settings, {revision, signal, isCurrent, onUsage}, aiConfig?)`，保存返回值，不要在每次渲染重建。`settings` 取 UI 已选择的内置壁纸及来源键，或现有壁纸流程压缩后的本地 data URI 和当前主题设置；不要消费聊天、命令行或远程图源的图片参数。`revision` 是本次基线编号。调用方、权限、配置、壁纸或相关设置改变时同步使 `isCurrent()` 返回 false、abort 旧 signal 并重新选择。只在会话内保留引用，不序列化。
- 渲染 `<WallpaperThemeCard review={review} onPreview={openDraft} onEvent={recordPhase} />`。独立开关默认关闭；仅一次明确允许后才会发送所展示壁纸的整幅缩略图及固定配色请求。官方 OpenAI / Anthropic 地址和精确目录型号须同时匹配图片能力；其他情形仅本地分析。关闭卡片应卸载或 abort。`visualMessages` 是可合并到英语字典的中文键词条。
- `onEvent` 仅提供 `{revision, phase}`，宿主按可信上下文补录时间、调用方和审批结果，接入可查看/清除历史；不得记录壁纸、配置、请求或异常正文。`sending` 表示用户批准，不表示已送达。不要将本模块内部方法注册为模型工具或 CLI 操作。
- B2 将可选 `ReviewContext.onUsage` 绑定到本次匿名任务上下文，例如 `async onUsage(event) { await usagePort.record({ ...event, taskId, sessionRef, taskType }) }`。`VisualUsageEvent` 是 W07 模型事件去掉这三个宿主字段的形状；不要从 `onEvent`、确认动作或聊天记录再次计数。仅 `pi_stream` 实际调度后报告 `running`，再报告一次 `completed`、`cancelled` 或 `failed`，共享 `requestId` 和 `startedAt`，不同 `eventId`。宿主按请求合并，保留撤销后的终态；调度不代表服务商已收到或计费。回调不阻塞请求，持久化失败处理由宿主负责，不得重发图片。
- `reported` 只含已上报的非负整数，`missing` 显式列出未知项。输入含已上报缓存读取和写入，不再叠加；即使失败或取消也保留已收到的有效部分。仅从限长响应提取计数，不传图片、请求正文、响应正文、地址、密钥或原始错误。未创建新统计存储。
- W04 的 `openDraft({revision, suggestion})` 先复核基线和操作模式，再将 `suggestion.after` 作为一组指定值变更交设置目录校验；`before` 仅含变化项，`metrics` 为本地估算，`source` 只标识强调色来源。不修改自动取色偏好。建议模式只读，其他模式经统一方案预览、冲突复核、授权、执行与恢复；本模块不写设置。图片授权不能代替设置审批，反之亦然。
- 验证：`pnpm test src/components/ai/visual/visual.test.js`。使用合成数值、模拟解码和 Tauri IPC，不调用实际服务。
