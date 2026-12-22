# Listary 文件对话框底部搜索框逆向分析

本文分析 Listary 6.3.2.88 在标准打开、另存为和文件夹选择窗口附近显示搜索框的实现边界。静态二进制结论来自本机只读 REA Evidence，进程与模块结论来自本机只读枚举，用户可见功能来自 Listary 公开帮助。本文没有操作 Listary 窗口，也没有采集完整运行时调用链。

## 观察事实

### 安装程序集与插件协议

REA 将 Listary.exe 分类为 .NET Framework 4.8、CIL、AnyCPU、IL-only 程序集。它引用 WPF 的 PresentationFramework、PresentationCore、WindowsBase，同时引用 System.Windows.Forms、Microsoft.WindowsAPICodePack.Shell、Listary.Interop、Listary.FileAppPlugin 和 Listary.FileAppPlugin.Host。该 PE 文件头为 x86 PE32，托管架构由 CLI 标志推导为 AnyCPU。P/Invoke 表包含 Shell、User32 等声明，声明本身不证明这些入口在这条功能链路中实际调用。[REA Evidence ev_5191ddce31fb2ad673e70f2c65fd32492a7c657c03615bc9f1b45abf0c28b0f9](../../analysis/listary/managed.json) · [REA Evidence ev_1f6060bf13b3b526bb7d4f539fd900604088da5b29876d50adadf519222ccb48](../../analysis/listary/listary-boundaries.json)

Listary.FileAppPlugin.dll 定义 IFileAppPlugin、IFileWindow、IFileTab、IGetFolder、IGetFileTabs、IOpenFolder、IOpenFolderAndSelectFile 和 IOpenFile 等协议。可见成员包括 BindFileWindow(IntPtr)、IFileWindow.Handle、IFileWindow.GetCurrentTab()、IGetFolder.GetCurrentFolder()、IGetFileTabs.GetTabs() 以及打开目录、打开目录并选中文件和打开文件的方法。接口还定义插件能力与 IFileAppPluginHost 消息方法。这是安装程序集公开的托管协议表面，不表示每个文件管理器实现了全部接口。[REA Evidence ev_9559d10150f2478bd29dd849b75abfdef8621b9895f661ab81b0fe6ec9206a96](../../analysis/listary/file-plugin-members.json)

Listary.FileAppPlugin.Host.dll 中存在 manifest、插件加载和宿主类型。Host 代码包含 ListaryPluginManifest.json、读取失败和插件接口发现等字符串，类型及成员包括 LoadPluginFrom、GetPluginInterfaces、Initialize、SendMessage、SendCopyData 和 PostMessage。因此可以确认安装的 Host 程序集实现了 manifest 驱动的插件加载/发现路径，并公开窗口消息能力。静态成员和字符串没有证明某个具体插件如何被注入或调用，也没有给出实际 IPC 负载格式。[REA Evidence ev_dc9995bad153f171576aa2f37479d0690cd5cbdf906d06aa828e97d4f24df476](../../analysis/listary/file-host-members.json)

### 搜索窗与 Shell/Win32 边界

Listary.exe 包含 FileManagerSearchWindow 和 DialogSearchWindow 两种窗口类型。两者都有 ShowWindow 成员和搜索框、搜索结果列表相关控件字段。SearchBarViewModel 含 Show、Hide、Activate、Close、PlacementBounds、ActiveMode、Query、SearchItemClicked、ExecuteSelectedItem 等成员。结合 WPF 程序集引用，可确认 Listary 自身实现了 WPF 搜索窗口和搜索栏视图模型。类型名称和成员不能单独证明窗口在屏幕上的位置、owner/parent 关系或其查询结果如何返回目标窗口。[REA Evidence ev_7a63ac82d07e70d49da819008afc9cfcae56e94bb09ab96c8cf4f5efccc8b758](../../analysis/listary/file-manager-search-window.json) · [REA Evidence ev_cf3071ccf2aca9748be77e995ad0e6f412f2460ac8ab9193b2b77afaba8f9811](../../analysis/listary/dialog-search-window.json) · [REA Evidence ev_ff04a797006a52fbf2af4e7a73b8fd21d84db68421196cfedcef633fd68b8f77](../../analysis/listary/search-bar-vm.json)

Listary.Interop.dll 声明 Shell namespace、Win32 窗口与消息结构，包括 COPYDATASTRUCT、SendMessage、PostMessage、SendMessageTimeout、SHCreateItemFromParsingName 以及 OpenFolderAndSelect / SHOpenFolderAndSelectItems。Listary.exe 的 P/Invoke 元数据也声明 SHCreateItemFromParsingName、User32 窗口消息、窗口定位和 Shell 相关入口。它们证明程序集具有这些原生边界声明，不能证明哪个搜索结果处理器调用了哪个 API。REA 对 P/Invoke 的范围是静态声明检查，没有验证目标系统导出解析或运行时调用。[REA Evidence ev_50cb424eb1cce1db88e25788a9122fa4f6298d0363ddef83d5106e9ce78206cb](../../analysis/listary/interop-members.json) · [REA Evidence ev_1f6060bf13b3b526bb7d4f539fd900604088da5b29876d50adadf519222ccb48](../../analysis/listary/listary-boundaries.json)

### 本机只读进程和模块枚举

本机观察记录显示 Listary.exe、listary-core.exe、Listary.Service.exe、ListaryHookHost32.exe 和 ListaryHookHost64.exe 存在并运行，Explorer 进程加载 Listary Hooks DLL。该记录是进程与模块枚举观察，不包含事件时序、调用栈或窗口交互证据。进程同时存在不能证明它们之间的调用顺序、HookHost 的注入方式或本轮搜索框的创建进程。

REA 文件来自 C:\\Program Files\\Listary 中的 Listary 6.3.2.88 安装产物。关键托管接口和窗口类型来自完整覆盖所选类型范围的静态元数据分析，但方法体不是 C# 反编译，且没有执行目标代码。Evidence ID 与本地 JSON 的对应关系见上述链接，JSON 是本机分析材料，不纳入 Git。

### 指定 Evidence 索引

| Evidence ID | 本文使用的观察 |
| --- | --- |
| ev_6c1fa2d2f927492ce68d208c72991dd44c5ca65571a02ccccf622c7b6becb42c | Listary.exe PE 安装产物身份和静态 artifact inventory |
| ev_5191ddce31fb2ad673e70f2c65fd32492a7c657c03615bc9f1b45abf0c28b0f9 | .NET Framework 4.8、WPF/WinForms/Shell/插件引用、AnyCPU、IL-only |
| ev_1f6060bf13b3b526bb7d4f539fd900604088da5b29876d50adadf519222ccb48 | Listary.exe 的 Shell/Win32 P/Invoke 声明边界 |
| ev_9559d10150f2478bd29dd849b75abfdef8621b9895f661ab81b0fe6ec9206a96 | FileAppPlugin 接口和 BindFileWindow、目录/文件导航协议 |
| ev_dc9995bad153f171576aa2f37479d0690cd5cbdf906d06aa828e97d4f24df476 | Host 的 manifest、插件加载/发现和 SendMessage 等成员 |
| ev_50cb424eb1cce1db88e25788a9122fa4f6298d0363ddef83d5106e9ce78206cb | Listary.Interop 的 Shell、COPYDATASTRUCT、消息和 OpenFolderAndSelect 声明 |
| ev_7a63ac82d07e70d49da819008afc9cfcae56e94bb09ab96c8cf4f5efccc8b758 | FileManagerSearchWindow、ShowWindow 和搜索控件字段 |
| ev_cf3071ccf2aca9748be77e995ad0e6f412f2460ac8ab9193b2b77afaba8f9811 | DialogSearchWindow、ShowWindow 和搜索控件字段 |
| ev_ff04a797006a52fbf2af4e7a73b8fd21d84db68421196cfedcef633fd68b8f77 | SearchBarViewModel 的搜索窗口、状态和结果执行成员 |
| ev_258dd35a0bea81366e7d4b73234e9b3c1b5e5815e9a390729ebd3b4cb696daeb | Listary.exe 内部 FileAppPlugin 导航实现成员的静态元数据 |

## 基于静态证据的推断

与证据相容的一条实现链路是：常驻 Listary 进程及 32/64 位 HookHost 观察或接入文件管理器窗口；适配插件通过 BindFileWindow(HWND) 绑定目标窗口；IFileWindow、IGetFolder、IFileTab 相关协议读取窗口、标签页和当前目录；Listary 自己的 WPF FileManagerSearchWindow 或 DialogSearchWindow 承载底部搜索界面；SearchBarViewModel 处理输入及搜索项选择；选择结果后，经插件接口、Host/窗口消息能力或 Shell API 执行 OpenFolder、OpenFolderAndSelectFile、OpenFile 或导航动作。该顺序是多个静态接口和类型表面组合出的架构推断，不是已观察到的运行时调用链。

接口按 IFileWindow/IFileTab 提供抽象并且 Host 有插件发现逻辑，说明 Listary 的文件管理器支持边界具有适配层的形状。公开帮助将 Windows File Dialog、Folder Dialog、Explorer 和部分第三方文件管理器分开描述，并提供各自的集成选项，进一步支持按宿主选择适配的推断。公开说明只描述用户功能，没有给出具体二进制协议或每个适配器的实现。[Quick Switch](https://help.listary.com/quick-switch) · [Integration](https://help.listary.com/options-integration)

搜索窗类型名和 PlacementBounds 状态与“独立搜索窗根据目标窗口位置放置”的设计相容。结合公开帮助所述 Quick Switch 位于文件对话框下方，可以推断其视觉上是配合对话框的伴随搜索界面。当前证据没有确定该 WPF 窗口是否为目标对话框的子窗口、owner 窗口、独立顶层窗口，或由另一个进程创建。公开帮助确认 Quick Switch 的用户位置和功能，不揭示 HWND 关系。[Quick Switch](https://help.listary.com/quick-switch)

## 尚未验证的细节

- DLL 的具体注入方式、Hook API、HookHost 与目标进程之间的控制路径和调用时序。
- Explorer、标准打开/另存为、文件夹选择及每一种第三方文件管理器的适配规则与兼容范围。
- 底部搜索窗的创建进程、HWND owner/parent/child 关系、焦点策略、定位时序和 DPI 行为。
- 查询执行的实际调用链、运行时 UI Automation 或 COM 调用、窗口消息编号及负载格式、Host 与服务/核心之间 IPC 的传输和序列化方式。
- 哪些路径由插件接口执行，哪些通过窗口消息或 Shell API 执行，以及失败、超时和提权窗口下的回退行为。

本文没有进行 Listary 运行时 UI 操作或完整窗口观察。静态声明、进程存在和模块加载均不能单独填补这些未知项。

## DesktopGo 可实现边界

DesktopGo 可以先实现自有 companion window 和搜索/窗口跟随原型。以 WinEvent 和 HWND 枚举发现并跟踪经限定的标准文件窗口，记录 HWND、PID、矩形、owner 关系及生命周期。DesktopGo 自己创建搜索窗口，复用现有搜索结果，把目录结果转为目标目录、把文件结果转为父目录，并保留原对话框的最终确认责任。窗口移动、隐藏、销毁、切换前台或目标身份变化时，应更新位置或结束会话。

标准 IFileDialog 的确定性导航需要持有该对话框的 COM 接口对象。使用自己创建并持有 IFileDialog 的测试宿主时，可以调用 SetFolder 并通过 GetFolder 验证结果。这适合验证“搜索伴随窗 + 标准对话框导航”的受控原型。生产中仅从另一个进程获得 HWND 并不能取得宿主创建的 IFileDialog 对象，因此不能据 HWND 直接调用 SetFolder。对外部标准窗口可以单独评估 UI Automation，例如在已验证控件树上读写地址栏或调用导航控件，再从对话框独立读回当前位置；pattern 不存在、操作语义不符或权限受限时，该路径不可用。UIA 不是通用的 IFileDialog 代理。[IFileDialog](https://learn.microsoft.com/en-us/windows/win32/shell/common-file-dialog) · [IFileDialog::SetFolder](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfolder) · [IFileDialog::GetFolder](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-getfolder)

UI Automation 能否读取或操作标准窗口取决于宿主暴露的控件与 pattern、线程响应和完整性级别。窗口消息仅在已识别控件且已验证消息语义时才有用，写入地址文字不一定会执行导航。UIPI 会限制低完整性进程向高完整性进程发送部分消息或输入。把代码注入宿主以调用宿主内部对象属于另一套高维护集成，需要宿主 ABI/版本适配、进程位数匹配和权限协调，不能由跨进程 HWND 自动获得这些能力。[UI Automation](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-overview) · [Window Messages and UIPI](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features#window-messages-and-uipi) · [Mandatory Integrity Control](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control)

Shell API 可打开文件夹或在 Explorer 中定位、选择文件，也可构造 Shell item，但这些能力作用于 Shell 导航/项目对象，不等于控制另一个宿主持有的现有 IFileDialog。同位数要求主要约束进程内 Hook DLL 与 HookHost；32 位和 64 位组件应分别构建与适配。跨进程窗口消息在 WOW64 下仍须正确处理 HWND、结构布局和指针参数，不能把进程内 Hook 的位数经验直接套用于消息通信。提权窗口还需单独评估 UIA、窗口消息和进程边界，首个原型限定在同一用户、同一完整性级别的已验证窗口。[SHOpenFolderAndSelectItems](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-shopenfolderandselectitems) · [SendMessage](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendmessage)

因此，DesktopGo 的最小实现边界是自有 companion window、限定窗口集合、明确的窗口会话和可独立验证的导航适配器。先用自有测试宿主持有 IFileDialog 验证 SetFolder/GetFolder，再在同权限的外部标准窗口上单独验证 UIA 导航能力。未验证窗口、模糊控件、读回不匹配、UIPI 阻挡或会话身份改变时，不应报告导航成功，可提供复制目标目录路径作为人工降级。该边界不依赖对 Listary 私有注入或 IPC 实现的猜测。

## 后续验收边界

- 自有测试宿主创建标准打开、另存为和文件夹选择窗口，记录其接口、HWND、PID、目录和文件名状态。
- companion window 随目标窗口移动并在目标隐藏、销毁或切换时关闭会话，且不会误操作另一个窗口。
- 自有 IFileDialog 宿主通过 SetFolder 导航，并从 GetFolder 独立核实当前位置。
- 对外部标准窗口仅对已验证 UIA 控件启用导航，并验证另存为文件名不变、对话框未被提交。
- 文件结果进入其父目录，目录结果进入该目录；目录刷新后读回路径与预期一致。
- 同权限、不同 DPI 和多显示器位置下检查窗口定位。提权及 32/64 位 Hook 适配另列试验，不计入首个原型支持范围。
