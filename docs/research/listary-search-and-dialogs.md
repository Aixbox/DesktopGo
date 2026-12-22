# DesktopGo 能否实现 Listary 的双击 Ctrl 搜索和对话框跳转？

**居中搜索可行性高，标准文件对话框内跳转可行性中等，自绘或提权窗口的通用适配可行性低。** DesktopGo 已能用 Everything 查到文件及其父目录。建议先验证能否让另一个程序的“打开”对话框进入指定目录，并独立读回当前位置。这一步决定了底部搜索条能为哪些程序提供一键跳转。

## 点击结果后，哪个窗口应该变化？

假设用户正在“另存为”里输入 `草稿.txt`，想把它存到和 `D:\项目\预算.xlsx` 相同的位置。在底部搜索“预算”并点击文件，应让**原对话框**进入 `D:\项目`，文件名仍为 `草稿.txt`。点文件夹 `D:\项目\附件` 则直接进入该目录。用户在“打开”框继续选文件，在文件夹选择框确认目录。打开、保存或选择都由用户最后确认。

普通资源管理器（Explorer）是独立的浏览窗口。DesktopGo 现有的 `launchApp` 会打开结果，`revealItemInDir` 会在资源管理器中定位项目。对话框模式需要单独的“在此窗口切换目录”动作，绕开启动和运行次数记录。[结果启动逻辑](../../src/components/search/useSearchResultLaunch.ts) · [文件右键菜单](../../src/components/search/FileResultContextMenu.tsx)

## 能从 Listary 确认什么？

- **用户观察**包括双击 Ctrl 弹出居中搜索框，选择文件或文件夹时出现底部输入框，以及点击文件结果后跳到所在目录。
- **官方说明**确认双击 Ctrl 呼出搜索栏，可自定义热键。Quick Switch 在打开或保存对话框下方提供文件夹搜索、建议、收藏和历史。官方分别列出 Explorer、文件对话框、文件夹对话框和特定第三方适配。上例的文件转父目录规则取自用户需求，具体适用范围待逐个验证。[文件搜索](https://help.listary.com/search-file) · [热键](https://help.listary.com/hotkeys) · [Quick Switch](https://help.listary.com/quick-switch) · [集成](https://help.listary.com/options-integration)
- **本机只读核对**发现 Listary 6.3.2.88、`listary-core`、`Listary.Service` 和 `ListaryHookHost32/64` 在运行，Explorer 加载了 `ListaryHook64-6.1.10.1.dll`。由此可推测 Listary 有进程内集成能力。双 Ctrl 的捕获方式、底栏的窗口归属和导航调用仍属未知。

## DesktopGo 的 Windows 实现设想

### 双击 Ctrl 呼出搜索

现有全局快捷键在组合键释放时请求显示启动台。双击 Ctrl 需要识别两次按下和释放。可在带消息循环的线程上用 `WH_KEYBOARD_LL` 识别两次独立轻击，例如在第一次松开后 350 毫秒内完成第二次轻击。长按、重叠按键、夹入其他键或超时就重置，忽略自动重复和注入事件。回调只投递触发信号，放行按键。两个程序可能同时响应双击，建议 DesktopGo 默认用普通组合键，双击和底栏各设开关。[现有快捷键](../../src-tauri/src/launchpad_shortcut.rs) · [微软键盘回调说明](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc)

参照 Tauri 无边框面板创建轻量搜索窗。现有权限列表按窗口标签授权，需为新标签单独配置最小权限，并增加页面入口。两种模式共用 `search_files` 和结果列表。全局模式在当前屏幕工作区居中，聚焦输入框，沿用打开动作。贴靠模式按 `SearchHit.isFolder` 取文件夹的 `path` 或文件的 `parent`，跳转前复核路径存在及类型。[面板](../../src-tauri/src/window/panel.rs) · [窗口权限](../../src-tauri/capabilities/default.json) · [Everything 命令](../../src-tauri/src/commands/search.rs) · [结果字段](../../src/lib/search/types.ts)

### 在原对话框中导航

持有对应 `IFileDialog` 实例的程序可以在显示期间调用 `SetFolder` 切换目录。外部工具通常只有窗口句柄（HWND），还缺少宿主的 COM 接口引用。建议先试进程外 UI Automation（UIA），能否自动跳转取决于宿主暴露的控件和操作。[微软 IFileDialog::SetFolder](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfolder)

1. **识别和跟随。** 现有前台事件只通知可见主窗。可扩展进程外 WinEvent 监听，把前台变化、移动、隐藏和销毁事件转给后台线程。以 `#32770` 等窗口类筛选候选，再用 UIA 核对地址栏、文件视图及确认控件。按所在屏幕 DPI 和工作区定位独立底栏，空间不足时贴上方。显示时保留原焦点，点击才激活输入框。[前台事件](../../src-tauri/src/running_app_status/events.rs) · [SetWinEventHook](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook)
2. **锁定目标。** Rust 端绑定原 HWND、进程 ID 和本次会话标识。只允许原框与底栏之间切换焦点，切到别处或原框消失就隐藏并作废会话。点击后先把焦点交还原框，写入和执行前分别复核前台窗口、进程及控件归属，防止迟到的结果操作另一个窗口。
3. **导航并核实。** 借鉴托盘代码的 UIA 控件查找，尝试对可编辑地址栏调用 `SetValue`，再调用明确属于地址栏的“转到”按钮的 `Invoke`。避开文件名框和对话框默认按钮。等待文件视图刷新，从退出编辑态后的地址栏重新读取完整路径并比对。单看刚写入的文本会误判成功。[托盘自动化](../../src-tauri/src/tray_icon_click.rs) · [SetValue](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationvaluepattern-setvalue) · [Invoke](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationinvokepattern-invoke)

自绘选择器可能缺少可操作的地址栏，提权窗口还受 Windows 权限边界限制。控件不明确、访问受限、超时或读回不符时，停止自动操作，提供“复制目录路径”供用户手动粘贴。避免向前台盲发回车，以免误保存或确认。

## 最小验证范围

优先在同权限测试程序的标准“打开”框中，用两个各含不同标记文件的本地目录做实验。先用固定路径从 A 切到 B，由测试程序通过 `IFileDialog::GetFolder` 独立验证当前目录为 B，同时检查原句柄仍有效、列表出现 B 的标记文件且对话框仍在等待确认。通过后再接入搜索，首版只为验证过的窗口启用自动导航。

后续分别验收文件与文件夹两种结果、另存为文件名保留、跨不同缩放比例的屏幕跟随，以及切窗或关窗后旧结果失效。双击 Ctrl 应只弹一次，长按、`Ctrl+C` 和 `Ctrl+V` 均应正常通过。以上为待验证的交互方案，本机核对范围限于版本、进程、安装目录和模块。
