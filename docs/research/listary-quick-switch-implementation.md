# Listary Quick Switch 底部搜索条实现分析

Listary 的 Quick Switch 是贴在 Windows 文件对话框附近的独立伴随界面。它把搜索、收藏和历史提供的目标目录，转换成原打开、另存为或文件夹选择对话框中的导航动作。公开资料确认了用户行为，本机进程与模块形态支持“进程内适配加独立搜索核心”的架构推断，但无法确认具体 Hook、COM 接口或 UI Automation 调用。

## 用户可见组件与职责

| 组件 | 面向场景 | 职责 |
| --- | --- | --- |
| 双击 Ctrl 搜索栏 | 桌面全局 | 呼出 Listary 搜索栏，查找文件或应用并启动结果。它不依赖文件对话框会话。 |
| Quick Switch companion window | Windows 文件对话框 | 显示在打开或保存对话框下方，搜索文件夹并跳转；可点击近期建议，或打开收藏与历史文件夹。它将目标目录应用到当前对话框。 |
| Explorer 直接输入搜索 | Explorer 目录浏览 | 在当前 Explorer 位置直接键入搜索，不打开全局搜索栏，也不等价于对话框底栏。 |
| 收藏与历史建议 | Quick Switch | 为常用或近期目标目录提供快捷入口，避免重复输入查询。 |

Listary 文档称 Quick Switch 可用于 Windows File Dialog，并说明 Explorer、File dialog、Folder dialog 和若干第三方文件管理器各有集成选项。第三方软件会被逐项适配，也可以因冲突禁用增强，因此不能从“底部搜索条可见”推导出所有软件都使用同一机制。[Quick Switch](https://help.listary.com/quick-switch) · [Integration](https://help.listary.com/options-integration) · [Search Files](https://help.listary.com/search-file) · [Hotkey](https://help.listary.com/hotkeys)

## 对话框模型与进程边界

Windows Vista 及之后的现代打开与保存窗口通常由宿主进程通过 `IFileDialog` 接口显示；旧式程序仍可能调用 `GetOpenFileName` / `GetSaveFileName` 一类 Common Dialog，也有程序完全自绘。文件夹选择窗口可能来自 Shell 对话框、旧式目录选择 API 或第三方实现。现代 Common Item Dialog 与旧式对话框的实现和控件树不同，旧式窗口常见顶层类 `#32770`，但该类只能作为候选线索，不能单独证明窗口语义。[Common Item Dialog](https://learn.microsoft.com/en-us/windows/win32/shell/common-file-dialog) · [Dialog Boxes](https://learn.microsoft.com/en-us/windows/win32/dlgbox/dialog-boxes)

`IFileDialog::SetFolder` 是持有对话框接口的调用方可用的导航 API。若 DesktopGo 仅在自己进程外取得目标 HWND，并没有宿主创建的 `IFileDialog` 对象引用，不能因此直接对该对话框调用 `SetFolder`。跨进程访问要通过另一个公开自动化/消息入口，或让代码在宿主进程可调用其对象；单有 HWND 不等于得到 COM 接口指针。[IFileDialog::SetFolder](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfolder)

常见窗口关系是宿主应用拥有文件对话框顶层窗口，Listary 另建一个顶层 companion window，再按对话框位置计算相邻位置。两者可能在激活、Z 序和焦点之间协作，不必是父子 HWND。是否使用 owner、子窗口、附加窗口、窗口消息或宿主内钩子，属于 Listary 私有实现，公开帮助页没有说明。

### 本机线索与架构推断

只读枚举记录到 `C:\Program Files\Listary\Listary.exe` 版本 `6.3.2.88`、`listary-core.exe` 版本 `0.2.4`、`Listary.Service.exe`，以及 `ListaryHookHost32.exe` 和 `ListaryHookHost64.exe`。3 个运行中的 Explorer 进程加载 `C:\Program Files\Listary\Hooks\ListaryHook64-6.1.10.1.dll`。这些是本机进程与模块枚举结果，不表示已静态或动态分析 DLL 的行为。

**强推断**是 Listary 将搜索/索引核心与 Explorer 或文件管理器集成分开，并以 32/64 位 Hook 宿主覆盖不同位数的目标进程。对话框出现时，进程内组件可能采集宿主窗口和输入活动，再与独立核心交换会话、候选目录和动作结果；核心可能不需要直接持有宿主的 `IFileDialog` 指针。

**待验证**包括 Hook 宿主是否负责 DLL 注入、Explorer DLL 如何安装、服务和核心之间的 IPC 协议、底栏窗口由哪个进程创建，以及导航最终用 COM、UI Automation、Win32、消息转发还是特定程序适配。进程名和 DLL 名称不能证明调用了 `WH_*`、`SetWinEventHook`、某个 COM 接口或 UIA pattern。

## 可能的实现链路

下列链路用于拆解 DesktopGo 原型，按每步区分 Windows 能力、Listary 未公开部分和第三方窗口限制。

1. **发现窗口事件。** **标准 API 可行**：`SetWinEventHook` 可监听窗口事件，配合前台窗口和 HWND 查询发现前台切换、创建、显示、移动和销毁。**闭源实现未知**：Listary 也可能用进程内钩子、轮询或混合方式。**第三方窗口边界**：窗口可能延迟创建、重建句柄或自绘，事件不一定说明它是文件对话框。[SetWinEventHook](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook)
2. **识别对话框并建立会话。** **标准 API 可行**：结合 HWND、所属 PID/TID、窗口类、owner/parent 关系、进程映像和 UIA 控件树判断候选类型并绑定短期会话。**闭源实现未知**：Listary 的判定规则没有公开。**第三方窗口边界**：自绘窗口可能没有标准类名或可访问控件，单靠 `#32770` 会漏检或误判。
3. **显示伴随窗口。** **标准 API 可行**：创建无边框窗口，根据对话框矩形、工作区、DPI 和显示器位置贴靠。**闭源实现未知**：Listary 的窗口 owner、激活抑制和多屏策略未知。**第三方窗口边界**：移动、最大化、跨屏和 DPI 上下文变化要求持续校准，空间不足时要选择受测位置。
4. **查询目标目录。** **标准 API 可行**：DesktopGo 可把 companion window 输入交给现有 Everything 搜索能力，并提供文件、目录、收藏及历史建议。**闭源实现未知**：Listary 官方帮助确认这些用户入口，但没有公开索引协议或内部消息格式。**第三方窗口边界**：不同文件管理器可能使用不同历史来源和适配行为。
5. **把结果归一成导航目录。** **标准 API 可行**：DesktopGo 可把文件结果转换为父目录、把文件夹结果作为目标目录。**闭源实现未知**：Listary 对不同对话框的详细转换规则尚未公开。**第三方窗口边界**：另存为文件名状态必须留给原对话框，点击文件不等同于确认打开或保存。
6. **在原对话框导航并核实。** **标准 API 可行**：持有 `IFileDialog` 的宿主可调用 `SetFolder`；跨进程可探索 UIA `ValuePattern.SetValue` 和 `InvokePattern.Invoke`。**闭源实现未知**：Listary 最终采用 COM、UIA、消息转发、宿主内适配或注入中的哪种方式尚未确认。**第三方窗口边界**：pattern 是否存在、写值是否触发导航、刷新后能否读回，都依控件实现而异。[ValuePattern.SetValue](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationvaluepattern-setvalue) · [InvokePattern.Invoke](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationinvokepattern-invoke)
7. **退出或降级。** **标准 API 可行**：观察窗口销毁与焦点状态，在成功时恢复原对话框焦点，在失败时提供复制路径。**闭源实现未知**：Listary 的具体恢复时序未公开。**第三方窗口边界**：权限、焦点策略或控件行为可能使导航不可用，需令会话失效并回到手动操作。

## 外部导航方案与边界

| 方案 | 适用前提 | 主要边界 |
| --- | --- | --- |
| 进程内 Hook/注入 | 在目标进程中运行适配代码，可接触宿主对象或其消息循环。 | 需处理 x86/x64、目标进程版本、崩溃隔离、签名/安全软件拦截、提权差异和宿主兼容性。Hook DLL 只存在并不代表获得 `IFileDialog` 实例。 |
| 跨进程 UI Automation | 对话框暴露稳定的编辑框、按钮和文件视图 pattern。 | 控件树/模式因 Windows 版本和宿主而异；UIA 调用可能阻塞或失败，目标窗口提权时受完整性级别/UIPI 限制。 |
| 窗口消息或地址栏控件写入 | 已准确识别控件并确认其消息语义。 | `WM_SETTEXT` 可能只改显示值而未触发导航；焦点落在文件名框时会污染另存为名称。UIPI 会限制低完整性进程向高完整性进程发送部分消息。 |
| Shell namespace / 宿主 COM | 调用端有正确进程上下文、接口对象或公开的宿主集成点。 | 外部 HWND 不提供宿主 COM 对象引用；Shell item 生成成功也不代表可令现有对话框跳转。 |
| 复制路径降级 | 能可靠解析目标目录，自动化导航无法完成。 | 要求用户在原窗口手动粘贴；可避免把不确定的自动动作误当成功。 |

Windows 的完整性机制区分 medium、high 等级，标准用户进程通常为 medium，管理员提升进程通常为 high。低等级进程不能随意写入高等级对象；UIPI 也会限制跨完整性边界的消息和输入。32/64 位进程不能随意加载不匹配位数的 DLL。底栏自身激活会改变前台窗口和焦点；高 DPI、多显示器、负坐标和窗口跨屏移动会影响贴靠位置。第三方程序可能用自绘控件、代理 HWND、不同导航规则或不公开 UIA pattern，因此适配范围必须按实测软件集合定义。[Mandatory Integrity Control](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control) · [Window Messages and UIPI](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features#window-messages-and-uipi)

`LowLevelKeyboardProc` 可配合 `SetWindowsHookEx` 观察键盘输入，适合解释双击 Ctrl 一类全局激活思路。该回调在消息投递前触发且有时限要求，不应承担搜索或窗口自动化等阻塞工作。公开帮助只确认 Listary 默认双击 Ctrl 的用户行为，具体捕获方式未知。[LowLevelKeyboardProc](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc)

## DesktopGo 实施建议

双击 Ctrl 搜索与 Everything 查询可复用 DesktopGo 现有搜索和热键能力。Quick Switch companion window 是另一条工作流，需要独立窗口生命周期、前台/窗口事件监控、对话框识别、会话绑定、目录导航适配层、当前位置验证及失败降级。第一版只启用 Windows 标准 `IFileDialog` 或明确经过实测的窗口集合，并在导航失败时提供复制目标目录路径；不要承诺兼容所有软件。

## 本机非侵入验证

可用 Windows Inspect 或自建 UIA 读取程序检查标准打开/另存为窗口的 HWND、所属 PID、控件树、可用 pattern、当前目录和文件名框值；用窗口枚举查询类名、owner/parent 和进程模块。所有检查只读，不改 Listary、系统设置或用户文件，不依赖截图。

以记事本或专用测试程序的标准打开、另存为窗口为对象，先记录 HWND/PID、控件树、当前位置和文件名。观察 Listary companion window 是否随窗口移动贴靠；搜索文件后检查是否跳到其父目录，搜索目录后检查是否直接进入该目录；另存为时验证文件名保留、导航结果正确且窗口仍等待用户确认。可以将观察到的公开行为记为验证结果，但不得据此宣称已识别 Listary 内部 API。

## 结论层次

- **已确认**：Listary 6.3.2.88 本机进程和 Explorer Hook DLL 线索；公开文档描述双击 Ctrl 搜索、Quick Switch 出现在 Windows File Dialog 下方、文件夹搜索/近期建议/收藏/历史，以及 Explorer 直接输入搜索和按应用选择集成。
- **强推断**：Listary 使用进程内组件集成 Explorer/对话框，32/64 位宿主配合独立核心完成搜索与窗口协作；具体窗口所有权和 IPC 形态没有被证实。
- **待验证**：Listary 的钩子类型、注入方式、对话框识别算法、导航 API、IPC、文件结果转父目录规则，以及第三方和提权窗口的支持范围。

## DesktopGo 最小原型验收

- [ ] 只在同权限的记事本或测试程序标准 `IFileDialog` 打开/另存为窗口启用 companion window，并记录 HWND 与 PID。
- [ ] 窗口移动、隐藏、切走和销毁时，底栏正确跟随、退出或作废旧会话。
- [ ] 选择文件导航到其父目录，选择文件夹导航到该目录。
- [ ] 另存为文件名保持原值，原对话框继续等待用户确认，没有自动提交打开/保存动作。
- [ ] 目标路径刷新后可从对话框独立读回并匹配，失败、超时或控件不受支持时提供复制目录路径。
- [ ] 在不同 DPI/显示器位置验证贴靠与焦点恢复，并确认超出首版支持窗口集合时不执行导航。
