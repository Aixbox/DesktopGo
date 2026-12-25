# 启动台预览接线（W08 / W11）

- 聊天窗口挂载一次 `await listenLaunchpadEntry(receive)`（`../useOpenAiWindow`），卸载时调用返回的取消订阅函数。入口只带 `entryId`、`kind`、`source`、`layoutMode`、`containerId`、`selectedIds`；按 ID 解析目录、保护项和授权，不能把提示当授权。`page-N` 从 0 计，`folder:` 前缀表示整夹，分组用原 ID。名称冲突、对象消失、选择改变由 W08 澄清。`previewMessages`、`previewCoverage` 分别位于 `entry.ts`、`coverage.ts`。
- 聊天宿主为一个窗口创建一个 `await connectLaunchpadPreview({plans,snapshot,image,onPlan,onApply,onDismiss,onError})`（`./client`）。`plans` 是 W02 协调器；创建时用闭包 `pipeline.measure = (settings,ref) => client.measure(settings,ref)`，`build` 由整合宿主调用 W03，按目标模式初始化、使用 `previous.draft` 保留手动调整，重新计算实际动作差异并复核保护范围。`snapshot()` 返回当前 W04 SettingsSnapshot，创建方案时传 `settingsVersion`。`image` 可选，仅接受本机已授权、只读解析的壁纸，不调用 W05 写入端口。启动台未连接时拒绝测量，不回退到聊天窗口尺寸。
- 创建、撤选、重开或文字修订成功后调用 `await client.show(plan)`；`onPlan` 用于展示手动调整或窗口变化后的新卡片，不要在该回调重复 show。无布局动作时用目标模式的本地基线展示剩余可视设置，不能直接提交该临时布局。取消或提交完成执行 `client.clear()`；窗口卸载 `client.dispose()`。用户退出预览 `onDismiss(ref)` 仅退出展示，保留日志。切换旧会话前先清理；旧会话仍走原有 `useAiLaunchpadPreview`。启动台 WebView 重建后重新连接。
- 对可视方案，聊天确认按钮调用 `client.requestApply(ref)`，不要直接提交；两个窗口都经启动台核对正在拖动/待回传编辑后进入同一个 `onApply(ref)`。此回调只请求 W08 的分级确认，由 W02 校验与提交。取消确认后重新 `show`。冲突/异常由 `onError` 展示并清理，重新读取最新方案，不自动重试写入。未识别的新文件夹结构、受保护的固定项操作不会作为普通拖动提交。

## 双窗口联调清单

仅在隔离测试目录使用 F1/F2 合成数据，禁用外发和真实系统执行器。用事件、DOM、日志版本和存储回读验证，不截图。

1. 分别从分页空白、同名侧栏组、文件夹、图标、多选打开助手；新建和已存在窗口分别验证一次，检查 `entryId` 去重、组 ID 和选择集合。删除目标后提交应澄清。
2. 分页切侧栏，改小图标、主题和 Dock；核对 `desktopgo:plan-preview-v1` 的 `measured` 与目标容器、实际列数，打开文件夹、切组、翻页、拖 Git 回常用，检查 W02 revision、最新差异与原两份正式布局。调整侧栏宽度触发重测，重发旧编辑、旧测量不得覆盖新版本。
3. 撤销主题再撤选模式，应只保留尺寸及 W08 的依赖提示；关闭聊天、退出预览、关闭启动台分别检查恢复。图标、子项、Dock 点击、菜单、键盘和拖出均不得触发启动或文件操作。退出后正常启动用受控替身确认。
4. 两窗口同时请求确认，仅一次进入确认；修改正式布局后旧方案应冲突。受控提交通过后核对写入的是 `preview.draft`，不是 Dock 投影。重启、关闭再启用 Dock，核对稀疏格、占位与整夹。
