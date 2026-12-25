# A10 · B2 接线

从 `skills/index.ts` 导入。每个应用源使用一个 `createSkillStore()`（WebView 本地存储，同源 Web Locks 串行写入）。`<SkillManager store={store} language={language} onPreview={openTask} />` 仅管理本地配方。`openTask({id, revision})` 应展示当前选择、范围、跳过原因及 W06 授权卡，再以该引用作为 `skills.preview` 的参数。编辑、删除使用读取时的版本；冲突时手动重新载入。`skillMessages`、`skillCoverage` 供集中注册。

在同一 `createPiHost` 上注册 W03 `registerGroupCapabilities`、本任务的 W06 `web.capability`，以及 `const remove = registerSkillCapabilities(host.registry, {store, current})`；销毁时注销。`current(context)` 仅匹配本机活动任务，返回 `{ signal, dockIds, web, budget }` 或 `null`：

- `signal` 来自任务级 AbortController。W01 `restrict` 纠正、撤权、切换任务或关闭时中止，废弃未确认的方案和 W06 任务；后续请求使用新控制器。`budget` 同 W01，每个子调用重新核算。`dockIds` 是当前真实 Dock 对象 ID，不是显示投影。
- 可选 `web` 是同一个 `WebTask` 实例。只查询 W06 未知批次中已获独立批准、完全属于当前选择的对象，参数上限按查询计。供应商和关键词只在 W06 卡中显示；用户纠正或接受分类后再基于新基线预览按用途/分类分组，不用搜索文本直接移动成员。
- 操作上下文及实时 Grant 同时包含允许的技能 ID、选择与相关容器 ID，以及所需操作：`skills.search`（`query?`、`offset?`）、`skills.load`、`skills.preview`（均用 `id`、`revision` 定位，搜索除外），按需另授 `web.lookup`、`group.plan`、`layout.arrange`。工作分组使用当前选择；仅保持 Dock 是对当前侧栏组或分页布局的排版预览，拒绝局部选择。技能步骤仅限预设类型，不解释名称、备注、脚本或历史对话。
- `steps[].status=skipped` 配 `reason` 表示步骤不可用、版本不支持或无匹配项，`next=review-skipped` 不能显示为全部成功。拒绝、过期、冲突、预算不足等中止后续调用；已发送的查询无法撤回，状态以 W06 为准。完整差异由 W03 的 `stage` 交给 W02，用户确认和正式应用走独立方案流程。外部仅允许 DesktopGo CLI 通过同一注册表和可信上下文调用，不新增独立接口。
