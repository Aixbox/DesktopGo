# Listary 搜索窗与文件对话框边界

本页保留公开行为和 DesktopGo 原型判断，具体逆向证据链已集中到[Listary 文件对话框底部搜索框逆向分析](listary-quick-switch-implementation.md)。本轮没有执行 Listary 运行时 UI 操作，也没有声称完成完整窗口观察。

## 能确认的行为与结构

公开帮助描述 Quick Switch 可用于 Windows File Dialog，在打开、另存为或文件夹选择场景中提供搜索、收藏和历史入口。帮助页还按 Explorer、File Dialog、Folder Dialog 及部分第三方文件管理器列出集成选项。用户行为可以确认到产品层，具体窗口创建和导航 API 仍需二进制或运行时证据。[Quick Switch](https://help.listary.com/quick-switch) · [Integration](https://help.listary.com/options-integration) · [Search Files](https://help.listary.com/search-file)

本机只读进程和模块枚举观察到 Listary.exe、listary-core.exe、Listary.Service.exe、ListaryHookHost32.exe、ListaryHookHost64.exe 正在运行，Explorer 进程加载 Listary Hooks DLL。这个事实只说明进程和模块存在，不能证明注入方式、调用顺序、搜索框创建进程或导航调用链。

REA 静态证据显示 Listary.exe 是 .NET Framework 4.8、WPF、AnyCPU、IL-only 程序集，并引用 Listary.FileAppPlugin、Listary.FileAppPlugin.Host、Listary.Interop、Microsoft.WindowsAPICodePack.Shell 和 System.Windows.Forms。Listary.FileAppPlugin.dll 公开 IFileAppPlugin、IFileWindow、IFileTab、IGetFolder、IGetFileTabs、IOpenFolder、IOpenFolderAndSelectFile、IOpenFile，以及 BindFileWindow、GetCurrentFolder、GetTabs 和窗口导航成员。Host 程序集包含 ListaryPluginManifest.json 读取、插件程序集加载、接口发现和 IFileAppPluginHost 的 SendMessage、SendCopyData、PostMessage。Listary.exe 还包含 FileManagerSearchWindow、DialogSearchWindow 和 SearchBarViewModel 的窗口与状态成员。Listary.Interop.dll 和 Listary.exe 存在 Shell/Win32、COPYDATASTRUCT、SendMessage、PostMessage、SHCreateItemFromParsingName、OpenFolderAndSelect 等声明。完整 Evidence ID 和限制见主文档。

## DesktopGo 原型边界

DesktopGo 可先做自有 companion window。窗口发现线程跟踪经限定的标准文件窗口，记录 HWND、PID、位置和会话生命周期。搜索结果将目录映射为目录，将文件映射为父目录，并在另存为场景保留原文件名和最终确认动作。

自有测试宿主持有 IFileDialog 对象时，可以调用 SetFolder 并通过 GetFolder 复核当前目录。跨进程只取得 HWND 时，不能据此直接得到宿主的 IFileDialog 对象。对外部窗口只能按已验证的 UI Automation 控件、窗口消息或宿主公开协议尝试导航，并在刷新后独立读回目录。UIA pattern 缺失、消息语义未验证、UIPI/完整性级别阻挡或目标会话改变时，应停止自动导航并提供复制路径降级。[IFileDialog::SetFolder](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfolder) · [UI Automation](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-overview) · [Window Messages and UIPI](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features#window-messages-and-uipi)

32 位与 64 位 Hook 适配需要分别匹配目标进程和注入组件的位数。首版限定同一用户、同一完整性级别和已验证窗口集合，提权窗口、第三方自绘对话框及未知插件协议列为后续适配范围。

## 证据等级

- **观察事实**：REA 静态元数据、程序集接口/成员、P/Invoke 声明、本机进程与模块枚举、公开帮助页面。
- **基于静态证据的推断**：常驻进程和 32/64 位 HookHost 负责接入或观察文件窗口，插件绑定 HWND 并读取当前目录，WPF 搜索窗口承载输入，结果通过插件、Host/窗口消息或 Shell API 执行导航。
- **尚未验证**：具体 DLL 注入方式、各宿主适配规则、搜索窗 owner/parent/child 关系、运行时 UIA/COM、IPC 格式、消息编号、第三方兼容范围和提权行为。

不要把上述推断写成 Listary 已观察到的运行时调用链。主文档中的 Evidence 链接和限制是本研究的依据。
