# DesktopGo AI 助手：集成验收与未开放动作

基线 `dcb1b2e`。**尚不具备全量发布验收证据**。代码路径未特别标注时相对 `src/components/ai/`。执行 `pnpm test`（合成输入、受控 IPC、临时数据库），或 `pnpm test src/components/ai/integration/acceptance.test.js` 查看清单断言。逐动作记录见 [ledger.js](../src/components/ai/integration/ledger.js)，可在仓库根运行 `node --input-type=module -e "import {actions} from './src/components/ai/integration/ledger.js';console.table(actions)"` 查看入口、优先级、风险、AI、CLI、原因及用例。此表不授予任何权限。

## 三个独立指标

- **登记**：从设置类型、搜索导航、Assistant/Cards 控制器调用、分组及资源 schema、产品导出和 CLI 路由交叉核对，去重后的 170/170 个来源动作有记录。另手工登记 18 个队列、撤销、联网、用量、分类和场景等动作，共 188 条（P0 87，P1 69，P2 32）。搜索偏好 13 个定位键归入同一个保存动作；额外未支持项单列。静态检查不等于枚举所有窗口控件：新组件必须接入来源检查，不能据此声称全应用登记率已达 100%。
- **按动作目标的 AI 实现率**：P0 44/46、P1 39/44、P2 13/13，共 96/103（93.2%）。按代码路径而非真机结果计，分子包括 20 个目标即读取、5 个目标即预览、71 个可送本人确认的修改。前两类不是写入。分母保留六个缺口与一个未通过发布门禁的联网操作。其余 85 个本人动作（手势、私有记录、授权与本机管理等）不计入自主能力；不表示能让模型代办。按所有动作口径为 96/188。
- **验收**：P0 19/23（82.6%）在下表受控范围内满足场景；01、08、13、19 只完成部分验证，不计通过。没有取得 Windows 真机、安装或外发签收。14 条扩展及 Pi 条目逐项标示验证边界，不用自动化套件的通过率替代发布通过率。

### 可定位但不能由助手修改的设置

`integration/acceptance.test.js` 的 six real settings controls 检查以下六个 `settingId` 在设置搜索与真实控件同时存在、CLI 不开放；另见 `../settings/AppearancePresetPicker.test.js` 和 `../settings/settingsSearchCatalog.test.js`。参数范围见 `settings/catalog.ts` 及 `product/search/options.ts`。下列风险为复核建议，不是新的授权。

| 设置入口 / 控件 | ID | 原因与风险 |
| --- | --- | --- |
| 设置 → 外观预设 / AppearanceSettingsCards | appearance-presets | L2 可调单项，不能按预设身份整套应用 |
| 搜索 → 使用启动记录优化排序 / ShortcutUsageSettings | shortcut-ranking | L3 使用习惯采集需要独立许可 |
| 搜索 → 最佳匹配目录 / BestMatchFolderSettings | best-match-folders | L3 本人选择目录，不由模型指定路径 |
| 搜索 → 注册应用 / BestMatchFolderSettings | registered-apps | L3 收录来源不属于查询偏好 |
| 搜索 → 收录的文件类型 / BestMatchFolderSettings | catalog-file-types | L2 索引范围不是临时结果类型 |
| 搜索 → 自动连接运行时 / SearchSettingsPanel | auto-start-runtime | L3 可诊断定位，不等于启用服务 |

### 装配和 CLI 限制

沿用 `useOpenAiWindow` 单次 `mountAssistantConsumers`、`conversation/controller` 按任务注册、`useAiSessionStartup` 历史导入屏障和 `conversation/run` 的单次计量。无需再挂监听、引入开发机 Pi 或修改锁文件。`src-tauri/src/lib.rs` 已注册 status/search/cancel 三个联网命令；可选组件依 [双摘要门禁](../scripts/ai-web/README.md)，不随普通构建启用。设置共 38 个目录项，31 个有计划路径；其余为内部引导、隐藏入口外观、文件策略及本人选目录，不提供通用写入。

唯一外部入口是 DesktopGo CLI。`cli/registry.ts` 有 14 个读/校验与 12 个草稿 ID；映射到清单为 12 个读取、14 个预览并申请动作（设置按字段计算）。仅 `iconSize`、`titleLineCount`、`themeMode` 进入 `cli/protocol.ts` 的设置白名单。`call` 要求 apiVersion 1；同调用方、方案 ID 和修订匹配才可提交、查结果、取消或撤销。单次租约 80 秒；提交审批还受方案更新时间加 15 分钟限制，撤销需已应用、可恢复、重新确认且无冲突。撤权不逆转已完成操作。原布局 `list/get/validate/preview/apply/restore/result/revoke` 仍走独立兼容分支，不能拿聊天批准代用。旧 Pi 全量 21、精简 13、已有卡片授权 10，工具清单不等于用户能力。

## P0 证据与主责

以下文件均为 `.test.js`（省略后缀）。F2 用 `contracts/tests/contracts` 验证过期、拒绝和基线变化，补偿另用真实方案协调器与注入失败。测试断言按状态、事件和回读，不用截图。

| 用例 / 主责 | 实际入口、证据与观察 |
| --- | --- |
| P0-01 W11 部分 | `conversation/host` F1：向预览通道回传 Git 拖动，改娱乐、撤主题；仅 VS Code、Steam 换组，Dock、分页和成员集不变，保留小图标。重建会话查历史、撤销并回读；不是 OS 重启。 |
| P0-02 W08 | `conversation/host`、`groups/groups`：当前组按 ID 限定，同名不扩权，固定夹、其他组不动。 |
| P0-03 W03 | `conversation/host`：空组编辑、首位重排、整夹移动，原 ID 与子项保留。 |
| P0-04 W03 | `groups/groups`：首组、中间组、指定去向、合并顺序正确，拒删最后一组。 |
| P0-05 W03 | `groups/groups`、`conversation/host`：组内排列、侧栏规划与分页建夹分离。 |
| P0-06 W10 | `preview/preview`、`plans/plans`：按目标尺寸测量，撤模式级联、保留独立项，退出不写正式布局。 |
| P0-07 W04 | `settings/settings`、`effects/consumers`：只读查询、下限及分类默认值、消费端状态断言。 |
| P0-08 W05 部分 | `effects/desktop`、`effects/effects`：模拟占用、旧键未注册、补偿失败，区分保存和生效。未实际注册。 |
| P0-09 W02 | `plans/plans`：SQLite CAS 拒绝旧版，重复窗口不重复落库。 |
| P0-10 W02 | `plans/plans`、`plans/recovery`：部分失败分项补偿、未恢复项需核对，逆操作保留独立修改。 |
| P0-11 W01 | `runtime/runtime`、`conversation/host`：隐藏、路径、指令式名称不产生权限，保护变更拦截写入。 |
| P0-12 W01 | `runtime/runtime`：建议拒绝草稿，精简发现可用，撤权中止并丢弃迟到结果。 |
| P0-13 W11 部分 | `aiSessionStartup`、`aiPreview`：旧会话读回、拒绝库/模式不兼容。`cli/protocol`、`plans/confirmation` 走兼容流程并核对撤销状态；未启动安装版 CLI。 |
| P0-14 W11 | `integration/acceptance`：设置、精简工具、控件、CLI 三字段核对；漏 UI、漏 schema、无原因、无用例分别触发失败。 |
| P0-15 W06 | `web/web` F3：关闭、拒绝与只排版零请求，部分批准只派发选中公开产品。 |
| P0-16 W06 | `web/web`、`web/view`：固定官网来源可见，歧义、广告、无结果不采纳，不执行外部指令。 |
| P0-17 W06 | `web/web`：同产品去重、缓存复用与失效，显式纠正优先，保留删除记录。 |
| P0-18 W06 | `web/web`、`conversation/host`：缺组件、预算、超时及撤权不重试，停止后迟到结果无效；本地路径独立。 |
| P0-19 W06 部分 | `web/web` 和 Rust web 测试只检查合成样例及派发边界。未在无 Pi 机器安装、未验证真实接收方。 |
| P0-20 W09 | `../settings/aiUsage/settings`、`../../lib/aiUsage/usage`：搜索定位，跨日筛选及会话总量比对，不新增请求。 |
| P0-21 W07 | `../../lib/aiUsage/usage` F4：1 任务、2 请求、1000 输入含缓存、200 输出、共 1200，检索和命中各 1，重放不增加。 |
| P0-22 W07 | `runtime/sseUsage`、`../../lib/aiUsage/usage`：失败/取消保留上报部分，缺价不作免费。 |
| P0-23 W07 | `../../lib/aiUsage/usage`：临时库重开、历史导入、二次确认分段清除，旧会话不回填，无正文。 |

## 扩展入口及复核限制

`B1` 指 `conversation/host` 调用 `resourceFlow.js`，`B2` 指 `product/integration.test.js`。下列均为受控测试，不代表对应原生系统、外发或个人操作完成。

| 编号 | 入口、证据与仍需确认 |
| --- | --- |
| RES-01 | IconAuditResults，B1 与 `resources/audit/audit`，限定可见 ID 只读；实际文件可用性待核。 |
| RES-02 | ResourceControls，B1 与 `resources/entries/entries`，批量句柄、编辑、拒绝和撤销；真实文件选择及源文件后果未试。 |
| RES-03 | CategoryDraftForm，B1、`resources/categories/visibility`，分类与布局分离；隐藏恢复只在本机验证，未用真实 PIN。 |
| RES-04 | 启动台组件，B1 与 `resources/widgets/widgets`，测量后建草稿并撤销；实际 DPI 待核。 |
| LIB-01 | LibraryDrawer，B1 与 `resources/library/library`，版本锁、比较、预览与撤销；跨屏适配待核。 |
| APP-01 | SearchResultCard，B2 临时结果、偏好 CAS 与拒绝；五项搜索缺口见上，未启动真实程序。 |
| HELP-01 | HelpCard，B2 与 `help/help`，按版本定位本机事实与出处；未读取个人日志。 |
| OPS-01 | BackupGuide，B2 先备份失败阻断；真实 ZIP、恢复重启须本人。 |
| OPS-02 | ModelUpdateCard，B2 公开模型只读，切换与更新分别审批；未获取真实更新或切换密钥。 |
| PRO-01 | ScenarioManager，B2 与场景测试，保存、比较及切换复核；真实多窗口组合效果待核。 |
| MEM-01 | PreferenceEditor，B2 与保护回归，建议非授权；实际本人核销待核。 |
| AUTO-01 | AutomationManager，`automation/automation`，默认关闭、试运行、过期、去重与撤销；未运行真实定时任务。 |
| VIS-01 | WallpaperThemeCard，B2、`visual/visual`，合成配色与独立许可；无个人图片或视觉发送。 |
| EXT-01 | DesktopGo CLI，`cli/protocol`，版本、读取、申请、拒绝、撤销与撤权；安装版进程身份待核。 |

## Pi 生态与核心

六项为产品集成，不表示安装同名扩展。除联网组件外，均按现有 React/核心实现验证；未用付费服务。

| 项目 | 入口和证据 |
| --- | --- |
| pi-web-access | WebEvidence / `web/web`，只模拟受限查证，发布待核。 |
| pi-ask-user | Cards / `conversation/host`，澄清回答不含批准。 |
| pi-tool-search | discover_tools / `runtime/runtime`，授权后分页发现。 |
| pi-tracker | 用量统计 / `../../lib/aiUsage/usage`，按任务计量与预算提醒，未定价为未知。 |
| Pi Skills | 技能管理 / `skills/skills`、B2，步骤按选区执行，不携带许可。 |
| pi-knowledge-search | HelpCard / `help/help`，随包本地检索，不扫描用户目录。 |

核心链路均由 `runtime/runtime.test.js` 驱动，使用合成传输；真实服务流式行为待核。

| API | 接线与观察 |
| --- | --- |
| beforeToolCall | `piAgent` → `runtime/catalog`，拒绝越权和超预算。 |
| afterToolCall | 同一目录，失败后拦截重复无效调用。 |
| agent.state.tools | `piAgent`、`runtime/controls`，精简动态加载和撤权清空。 |
| agent.steer() | `runtime/controls`、`conversation/host`，收窄范围，旧草稿失效。 |
| agent.followUp() | `runtime/controls`，排队去重，可取消未开始项。 |
| transformContext | `piAgent`，同范围延续，撤权历史不注入。 |
| agent.subscribe() | `piAgent` 与 `runtime/controls`，进度和 F4 事件去重。 |

## 后续验证与回退

获得授权后在独立 Windows 测试用户中复跑 F1 的真实拖动、重启和撤销，双窗口对照设置与启动台；人为占用快捷键核对系统注册和补偿；安装版 CLI 同调用方执行旧流程，换调用方应拒绝。联网另需批准的离线组件与干净 NSIS 环境，先核对关闭零请求，再单独批准固定 DBeaver 样例，核对 `api.exa.ai`、字段、请求数和停止后的队列；不以搜索结果排名判断。Rust 默认忽略 `component_probe` 与图标缓存基准，不能计入通过。未触碰个人数据或执行安装、真实外发。

本次修改对齐双语入口，增加集成测试和清单；无新迁移、监听或权限。回退时可单独还原入口文案及其测试，验收文件不参与运行时。旧模块的风险不因移除清单而消失。
