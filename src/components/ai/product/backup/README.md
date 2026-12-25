# OPS-01 · B2 接入

每个受信任宿主创建一个 `const flow = createBackupFlow(authority)`。`flow.register(registry)` 只注册 `backup.status` v1（参数 `{}`，目标 `backup:profile`，返回注销函数）。调用方身份、日志、授权版本和有效期使用 W00/W01；不向模型暴露 flow、批准对象、原生服务或 W02 日志。无磁盘备份索引，`archivePresent` 固定未知；`lastVerified` 是该实例最近一次成功校验，不表示文件仍存在，更不是批准。`null` 快照计数表示读取失败，不等于零。

| 用户动作 | UI | 内置 AI / DesktopGo CLI | 授权、限制 | 验收 |
| --- | --- | --- | --- | --- |
| 查询与区分恢复范围 | BackupGuide | backup.status | L0；只返回计数、可用性和范围 | OPS-01 flow.test.js |
| 保存布局版本 | layoutLibrary / saved-layouts | 仅导航，复用布局库 | 沿用布局库确认，不能充当完整备份 | OPS-01 guide.test.js |
| 新建完整 ZIP | backup / backup-create | 仅引导 | 本人单独 L3 backup.create，原生保存框 | OPS-01 flow.test.js |
| 校验所选 ZIP | BackupGuide 或 backup / backup-restore | 仅引导 | 本人单独 L3 backup.verify，校验后释放预览 | OPS-01 flow.test.js |
| 覆盖恢复与重启 | backup / backup-restore | 不开放，只引导 | L4；本人重新选文件、审阅并确认，不传预览票据 | OPS-01 guide.test.js、settings/backup.test.js |

- `BackupGuide` 传 `status={await flow.status()}` 的本地状态及 `onNavigate({key,id})`（仅导航，不能自动触发按钮）。词条为 `backupFlowMessages`。仅在 `settings` 窗口传 `onVerify(action, signal)`：真实点击后由可信 UI 为该操作签发单项确认，调用 `flow.verify(action, request)`，刷新状态。Rust 限制窗口标签且创建时要求 AI、拖动、预览均已结束；先暂停任务，不要在模型调用栈里创建。停止等待不会关闭系统对话框或删除已写 ZIP，等待原生结束后重新核对。仅记录来源、时间、批准和结果码。
- “先备份”由宿主在任务上锁定并随修订保留。聊天、预览和经验证的 DesktopGo CLI 统一转交设置宿主 `flow.confirmAfterBackup(plans, ref, request, approvals, backupApproval)`，**替代**直接 `submit/confirm`；不能提供该宿主时拒绝提交。`approvals` 为 W02 方案逐项批准，`backupApproval` 为同一版本独立 `L3`、`targetIds: ['backup:profile']`、单项 `diffIds`；`authority.consume` 需核对真实手势、任务、操作、版本、差异与对象并一次性核销。不得把校验按钮当作方案批准。创建失败不重试，成功后由 W02 再检查基线和批准；晚到结果不放行。不要以设置页曾创建成功、第三方事件或聊天内容替代这次调用。
