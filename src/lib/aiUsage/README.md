# 本机 AI 用量接线

从 `src/lib/aiUsage/index` 导入。只使用现有 Tauri `get_layout_payload`、`set_layout_payload(expectedRevision)`，独立 SQLite KV 项 `desktopgo.ai.usage.v1`。写入由同源 Web Locks 串行化，数据库再校验版本。无锁、损坏或写入失败返回拒绝，不回退到临时内存或覆盖原数据。没有新增命令、模型工具、外部接口或依赖。

## 启动与采集（受信任宿主）

```ts
const migrated = await usagePort.importHistory(loadUsageHistory)
// loadUsageHistory 来自 src/lib/aiOrganizeSessions。失败必须阻止首次会话写入和任务启动。
if (!migrated.ok) return不要在计量已开始后从累计会话补账。
const dispose = listenPiUsage(usagePort.record)
```

- W08/W11 优先使用 `src/components/settings/aiUsage/ready` 的 `await usageAccess.ready()` 作为首次会话写入和计量前的统一屏障；失败时提示重试。不要以普通会话读取器 `loadAiOrganizeSessions` 替代严格历史投影。设置窗口已通过单次调用接入计量，不再订阅。
- 其他每个发起请求的窗口订阅一次并在卸载时 `dispose()`。W06 同样直接传 `usagePort.record`，每次检索（含跳过、缓存）用独立 `queryId`，进度和终态沿用原 ID、开始时间、任务和会话。W01/W06 的 `taskType`、`capabilityId`、`provider`、`model` 只传标识，不含用户文本。不要从 `listenPi` 再记账。
- 需要展示持久化失败或即时提醒时，用同一个异步包装器接收上述事件：`const saved = await usagePort.record(event)`，失败只提示，不重发请求；成功后在终态调用 `await usagePort.takeReminders()`，将成功结果中的每条通知交本机 UI。每月每种阈值只领取一次；不改变授权或中止任务。无通知接收方时不要领取。
- `importHistory` 只读一次启动前快照。第一次实时写入或清除也会关闭导入窗口，防止已计量的轮次通过历史再次加入。旧记录按助手轮次时间归档，保留已知请求数及 `/usage` 的旧归档差额，不推测各次调用、服务商、费用或缺失时间。无日期部分仅计入全部时间；未知日期分组键为 `null`，明细时间 `0` 不应渲染成 1970 年。

## W01 / W06 关联与筛选 ID

- 同一 `sessionRef`、`taskId` 的所有记录按 W01 `task` 的 `taskType` 筛选、分组并展示明细，跨日也适用。W06 的 `organize` 等用途不另立任务。未收到任务事件时依次回退到同任务的最早模型、工具或检索事件，后续收到任务即按新归属查询。
- W06 固定接收方 `Exa (api.exa.ai)` 的计量 ID 为 `exa`。费用表用 `{kind:'search', provider:'exa', ...}`，查询用 `load({provider:'exa'})`，界面展示名不可当筛选值。未知地址记 `unknown`，不估价。模型费用和筛选仍用 W01 的服务商 ID，如 `openai`；按模型 ID 可关联相应工具和检索，不会把检索费用计作模型费用。
- 独立联网连接测试沿用 W06 的 `taskType:'connection-test'` 和独立 `sessionRef/taskId/queryId`，筛选 `{taskType:'connection-test',provider:'exa'}`；W01 模型连接测试使用 `taskType:'connection'`。两者不混计，不要用同一 ID 重放多次测试。

## 设置界面（只在本机）

- `usagePort.load()` 默认最近七天，`load({})` 全部。`usageRange('today'|'7d'|'30d'|'month'|'all')` 或自定义本地日期闭区间，合并 `UsageFilter`。会话导航优先传 `await usageSessionRef(session.id)`；本机查询也接受原始 ID，结果只返回匿名引用。日分组按每次发起时间计，跨日活跃任务、会话不应跨组求和。任务状态以任务终态为准；检索用其自身服务商，模型筛选按工具关联的请求匹配。
- `Result` 失败显示加载失败；成功后 `!hasRecords` 无记录，`hasRecords && !totals.sessions` 无匹配。`firstKnownAt` 为最早已知记录，`unknownDate` 指存在未知日期，`hasHistory` 指当前包含旧汇总。`missing` 为分字段缺失请求数，`totals.incomplete` 还包括无法拆分的旧请求。不要把缺失计数显示为已知零用量。
- `costs` 按类型、来源、币种分桶，`estimate === null` 表示未知；同类各桶 `covered` 之和 / `total` 之和为覆盖率。标注“估算，非账单”，不跨币种相加。默认未定价；有经核验的价格时所有窗口统一用 `createUsagePort({ prices })` 创建，提供带来源、有效时间 `[validFrom, validUntil)` 的 `UsagePrice[]`。模型单价按百万 Token，普通输入先扣缓存；检索按次。不得使用 Pi 占位零价格。
- `getBudget()` / `setBudget({ tokens?, cost?: { currency, amount } })` 读写月提醒，`setBudget({})` 关闭。`takeReminders()` 的 `partial` 表示只覆盖已知值。
- 第一次点击调用 `prepareClear({from,to})` 或 `prepareClear({})`，展示精确区间及 `affected` 记录数。仅本人二次确认后在同一实例调用 `clear(range, approvalRef)`；取消、切换范围或卸载调用 `cancelClear()`。两分钟内单次使用，版本变化需重新确认；不向工具、模型或跨窗口事件公开凭据。仅保留匿名去重摘要避免重放，提醒配置不变。

验证：`pnpm test src/lib/aiUsage/usage.test.js`。测试使用临时磁盘 SQLite、受控 IPC 和锁替身、W01 实际计量器与 F4 合成输入，不访问个人数据、搜索或模型。
