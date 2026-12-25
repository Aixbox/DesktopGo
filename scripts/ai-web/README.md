# DesktopGo 内部联网查证组件（W06）

## 发布门禁 / Windows 安装

这是可选的内部组件，不提供搜索命令、服务器、MCP 或其他公开协议。对外仍只有 DesktopGo CLI。**未注册、未在编译期固定两个文件摘要、缺少组件、预检失败、没有专用 Exa 密钥或没有独立授权时不向服务商发送请求。** 默认构建不固定摘要，产品功能关闭。仅在独立 Windows 安装验证、许可复核和获批准的公开样例外部联调通过后才可开放发布。

在 Windows x64，使用官方带 LICENSE 的 Node.js 22.19+（22.x，实测 22.23.4）、npm、Windows tar 和项目 Rust 工具链。在本目录执行：

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm pack pi-web-access@0.49.0 --ignore-scripts
npm run build
npm test
node probe.mjs
npm run pack:windows
```

前两步仅获取构建依赖，可使用已缓存的包。构建验证固定版本 tarball SHA-512，esbuild 只打入扩展入口及所需静态依赖，不安装 Pi CLI、不运行 npm 生命周期。Pi TUI/会话为最小宿主接口，不提供模型或命令执行，其他依赖的动态入口不启用。扩展关于缺少动态工具激活的提示是预期的，宿主仅保存 `web_search`，不注册其他工具。产物带 Node.js、pi-web-access (MIT)、TypeBox、p-limit 和 yocto-queue 许可；esbuild 仅构建期使用。`probe.mjs` 用当前 Tauri 依赖离线编译真实命令模块并运行假响应预检，不替代整应用注册检查。`pack:windows` 只打包指定的七个文件，解压比对字节后再次运行隔离测试。构建目录、归档和探针临时文件不入库。

分发时签署并验证 `desktopgo-ai-web-win32-x64.zip`，解压至受保护的 DesktopGo 安装目录，形成 `<exe 目录>/ai-web/{node.exe,bridge.mjs,LICENSE-*}`，不使用 PATH 中的 Node。发布工程在编译 DesktopGo **之前**将审核通过的 `npm run build` 输出的两个 SHA-256 分别赋给构建环境 `DESKTOPGO_WEB_NODE_SHA256`、`DESKTOPGO_WEB_BRIDGE_SHA256`，不可从用户机器上的文件动态信任。不要以测试产物摘要作为发布批准。用户单独为 DesktopGo 进程配置 `DESKTOPGO_EXA_API_KEY` 并重启；不要把值放入构建环境、命令行、前端或日志。未实现凭证编辑器。退出应用后移除 `ai-web` 即可卸载；设置里可另行清缓存。

运行时每次执行前验证文件，子进程使用新的临时目录、白名单环境及 Node 权限限制。仅写临时 `web-search.json`，启用 `retrievalOnly:true` 和 `webSearch.allowedProviders:['exa']`。扩展在不可用作真实凭证的占位值下调用 `web_search`，固定 `includeContent:false`；不读全局 Pi、浏览器、系统代理或模型配置。扩展的 fetch 只可产生一条已校验的检索意图，Rust 再次对照编译内置的公开产品目录，或对目录外的手工核实信息执行同等输入校验并取得本次原生确认，然后重建 **POST https://api.exa.ai/search**，仅含 `{query,type:'auto',numResults,contents:{highlights:true}}`。真实密钥仅由 Rust 加入请求头；不跟随重定向或换服务。Exa 仍可能自行生成摘要或收费。Rust 限制响应大小并在扩展处理完成后只交付来源和截短摘要；取消丢弃 HTTP future 并终止子进程。`ai_web_status` 使用合成数据，不发 HTTP。`sent` 在调用 HTTP 客户端时标记，包括网络失败，不表示服务商一定收到。

## W11 接线清单

- `src-tauri/src/agent/mod.rs` 增加 `pub(crate) mod web;`，在 `src-tauri/src/lib.rs` 的 handler 中分别注册 `agent::web::ai_web_status`、`agent::web::ai_web_search`、`agent::web::ai_web_cancel`。仅允许 `ai` 和 `settings` 窗口，后者仅可测试 DBeaver。不要把 native invoke 或设置接口注册为模型工具。
- `src/components/ai/web/index.ts`：各窗口复用一个 `createWebSettings()`。W09 用 `status()` 读取 `mode,budget,version,provider,verified,keyConfigured,available`；说明接收方、关键词、费用、停止限制后由用户调用 `configure(mode,budget,version)`。`testConnection({version,keywords:'DBeaver 软件用途'},signal,usage)` 仅由用户主动测试触发；`clearCache()` 不清用量。专用密钥缺失或预检失败时禁用联网。只有 `products.json` 内的已识别产品可按预设授权自动查询；目录外只允许下述手工核实流程。
- W01 每个应用宿主创建 `createWebHost(settings)`，每项任务调用 `begin(input)`；`items.visibility` 必须由可信本地应用元数据或人工核验产生，路径、昵称、文档、隐藏项不能标为 `public-app`。`categories` 来自现有目标，可用 `purposes` 指定映射。`noWeb` 取自用户限制，不允许模型修改。`current(snapshot)` 必须复核实时授权/保护/基线，变更时取消信号；结束、断线或关窗调用 `end(taskId)`。仅将 `task.capability` 注册到 W00 注册表，用完注销：`web.lookup` v1、L0、闭合参数 `{objectId}`，依赖独立检索许可。CLI 同样检查，不提供自由查询。`task.lookup` 实现 ClassificationPort；`task.run(request)` 仅运行当前已授权批次。自动模式第一批可在展示清单后调用，下一批必须 `nextBatch()` 并单独确认。W07 注入 `usage.record`，匿名 `sessionRef`，取消时立即停止交付证据，宿主在后台 `await task.flushUsage()` 等待派发回执及记录完成，勿以此阻塞取消界面；回执晚到仍按 `sent` 计一次，IPC 丢失的未知派发不冒充跳过。
- W08 可挂载 `web/WebEvidence.tsx` 的 `WebEvidence`（key=taskId）或取 `consent()/progress()/evidence()` 渲染；`approve(queryIds)`、`stop()` 仅限本地交互，不能经模型 Answer 授权。`decide()` 仅生成选择，不直接应用；将确认的选择交 W02/W03 校验最新草稿。只查用途不移动。`onOpenSource` 仅在用户点击后用既有安全入口打开。`onRemember` 单独明确操作才调用 `settings.remember(name, category.name, task.user)`；删除传 null，返回冲突时重读。现有分类存储按名称而非厂商区分，跨模块修改也应调用 `invalidate(name)` 并同步基线；旧保存接口非数据库 CAS，其他写入方需共用 `desktopgo.web.categories` 锁。UI 文案随独立组件内置中英文。

## 目录外软件：W08 受信任交互

- 宿主先验证选择、保护、类型和来源。`public-app` 或 `unverified` 且 `application:true`（已确认是软件，未确认公开身份）才可核实。私人文档、隐藏项、路径、参数、疑似内部软件不要作为候选交入。不得让模型填写核实数据、调用核实或授权接口。
- `WebEvidence` 已内置核实控件。自定义界面用 `task.reviewList()` 取本地待核实对象，要求用户逐项填写公开产品名、厂商/项目团队和官网根域名并确认其公开性，再调用 `task.verify(objectId,{name,vendor,host})`。例如 `DbGate`、`DbGate Team`、`dbgate.org`。保守限制为中英文、数字、单空格，官网仅接受与名称或厂商对应的常见根域名；无法确认则 `task.skipReview(objectId)` 留在原位。官网不出站，不自动打开或抓取。已有目录同名但来源冲突不能通过手工覆盖。
- 核实不等于批准。检查本地规则与同产品有效缓存后，待查项显示在 `consent()` 或下一批中，展示 Exa 与确切的 `DbGate DbGate Team 软件用途`，即使设置自动也要求另行 `approve`。两分钟后失效；相同产品合并对象时旧查询 ID 作废。`ai_web_search` 入参为 `{id,product:{name,review},count,timeoutMs}`，其中可选 `review` 只传结构化身份和期限，不是授权令牌；Rust 仅接受 `ai` 窗口请求，用项目已注册的 `tauri-plugin-dialog` 再确认一次，原生答复只在该次调用内消费。拒绝、取消或过期均不派发；关闭原生对话框之前已取消的请求不会因稍后点击同意恢复。原生确认等待不计入检索超时。
- 仅官网且名称、厂商和用途相符时才映射现有分类；不能确认时保留合格的官网出处供人工选择。记住操作仍独立于核实、查询以及草稿采纳。

## 实测边界

根目录 `pnpm test src/components/ai/web/*.test.js` 验证 P0-15～18、F3、检索计量和权限。Windows 本地进程预检、扩展假响应、取消和 ZIP 解压复验不访问真实 Exa。**P0-19 仍阻塞**：未在没有全局 Pi 的干净机器安装完整 DesktopGo，未授权真实外发，未验证网络计费、应用打包签名、真实跨窗口停止或生产密钥。主控还需完成共享入口注册及 W01/W02/W07/W08/W09 联调。
