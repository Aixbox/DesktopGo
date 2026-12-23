#[cfg(windows)]
use std::cell::RefCell;
#[cfg(windows)]
use std::ffi::OsStr;
#[cfg(windows)]
use std::mem::size_of;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use std::ptr::null_mut;

#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
use windows::core::{Interface, PCSTR, PCWSTR, PSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RPC_E_CHANGED_MODE, WPARAM};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::ClientToScreen;
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED,
};
#[cfg(windows)]
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
#[cfg(windows)]
use windows::Win32::UI::Shell::{
    IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHBindToParent, SHParseDisplayName,
    CMF_CANRENAME, CMF_NORMAL, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX,
    GCS_VERBA,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, CreatePopupMenu, DefWindowProcW, DestroyMenu, GetCursorPos, GetMenuItemCount,
    GetMenuStringW, GetWindowLongPtrW, InsertMenuW, PostMessageW, SetForegroundWindow,
    SetWindowLongPtrW, TrackPopupMenu, GWLP_WNDPROC, HMENU, MF_BYPOSITION, MF_STRING,
    SW_SHOWNORMAL, TPM_LEFTALIGN, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_DRAWITEM, WM_INITMENUPOPUP,
    WM_MEASUREITEM, WM_MENUCHAR, WM_NULL, WNDPROC,
};

#[cfg(windows)]
const COMMAND_ID_FIRST: u32 = 1;
#[cfg(windows)]
const COMMAND_ID_LAST: u32 = 0x7FFF;
#[cfg(windows)]
const REVEAL_ID: u32 = COMMAND_ID_LAST + 1;
#[cfg(windows)]
const CMIC_MASK_UNICODE: u32 = 0x0000_4000;

#[cfg(windows)]
thread_local! {
    // Shell 级联菜单和 owner-draw 依赖宿主窗口消息，需要在弹出期间临时转发到 IContextMenu2/3。
    static ACTIVE_CONTEXT_MENU_HOOK: RefCell<Option<ActiveContextMenuHook>> = const { RefCell::new(None) };
}

#[cfg(windows)]
struct ActiveContextMenuHook {
    previous_wndproc: WNDPROC,
    context_menu2: Option<IContextMenu2>,
    context_menu3: Option<IContextMenu3>,
}

#[cfg(windows)]
struct ContextMenuHookGuard {
    hwnd: HWND,
    installed: bool,
}

#[cfg(windows)]
impl Drop for ContextMenuHookGuard {
    fn drop(&mut self) {
        if !self.installed {
            return;
        }

        ACTIVE_CONTEXT_MENU_HOOK.with(|state| {
            if let Some(hook) = state.borrow_mut().take() {
                let previous_raw: isize = unsafe { std::mem::transmute(hook.previous_wndproc) };
                unsafe {
                    let _ = SetWindowLongPtrW(self.hwnd, GWLP_WNDPROC, previous_raw);
                }
            }
        });
    }
}

#[cfg(windows)]
struct PopupMenuGuard(HMENU);

#[cfg(windows)]
impl Drop for PopupMenuGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.0);
        }
    }
}

#[cfg(windows)]
struct PidlGuard(*mut ITEMIDLIST);

#[cfg(windows)]
impl PidlGuard {
    fn as_ptr(&self) -> *const ITEMIDLIST {
        self.0 as *const ITEMIDLIST
    }
}

#[cfg(windows)]
impl Drop for PidlGuard {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_null() {
                CoTaskMemFree(Some(self.0 as *const _));
            }
        }
    }
}

#[cfg(windows)]
struct ComInitGuard {
    should_uninitialize: bool,
}

#[cfg(windows)]
impl ComInitGuard {
    fn new() -> Result<Self, String> {
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if result == RPC_E_CHANGED_MODE {
            return Ok(Self {
                should_uninitialize: false,
            });
        }

        result
            .ok()
            .map_err(|error| format!("无法初始化 Windows Shell 上下文菜单 COM 环境：{}", error))?;

        Ok(Self {
            should_uninitialize: true,
        })
    }
}

#[cfg(windows)]
impl Drop for ComInitGuard {
    fn drop(&mut self) {
        if self.should_uninitialize {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn shell_context_menu_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let hook_snapshot = ACTIVE_CONTEXT_MENU_HOOK.with(|state| {
        state.borrow().as_ref().map(|hook| {
            (
                hook.previous_wndproc,
                hook.context_menu2.clone(),
                hook.context_menu3.clone(),
            )
        })
    });

    if let Some((previous_wndproc, context_menu2, context_menu3)) = hook_snapshot {
        if should_forward_menu_message(msg) {
            if let Some(context_menu3) = context_menu3 {
                let mut result = LRESULT(0);
                if context_menu3
                    .HandleMenuMsg2(msg, wparam, lparam, Some(&mut result as *mut _))
                    .is_ok()
                {
                    return result;
                }
            } else if let Some(context_menu2) = context_menu2 {
                if context_menu2.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                    return LRESULT(0);
                }
            }
        }

        if let Some(previous_wndproc) = previous_wndproc {
            return CallWindowProcW(Some(previous_wndproc), hwnd, msg, wparam, lparam);
        }
    }

    DefWindowProcW(hwnd, msg, wparam, lparam)
}

#[cfg(windows)]
fn should_forward_menu_message(msg: u32) -> bool {
    matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
    )
}

#[cfg(windows)]
unsafe fn install_context_menu_hook(
    hwnd: HWND,
    context_menu: &IContextMenu,
) -> Result<ContextMenuHookGuard, String> {
    let context_menu2 = context_menu.cast::<IContextMenu2>().ok();
    let context_menu3 = context_menu.cast::<IContextMenu3>().ok();
    if context_menu2.is_none() && context_menu3.is_none() {
        return Ok(ContextMenuHookGuard {
            hwnd,
            installed: false,
        });
    }

    let previous_raw = GetWindowLongPtrW(hwnd, GWLP_WNDPROC);
    let previous_wndproc: WNDPROC = std::mem::transmute(previous_raw);

    ACTIVE_CONTEXT_MENU_HOOK.with(|state| {
        let mut state = state.borrow_mut();
        if state.is_some() {
            return Err("当前已有一个 Shell 上下文菜单在处理中，请稍后重试。".to_string());
        }

        *state = Some(ActiveContextMenuHook {
            previous_wndproc,
            context_menu2,
            context_menu3,
        });

        Ok(())
    })?;

    let next_wndproc = shell_context_menu_wndproc as *const () as usize as isize;
    let _ = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, next_wndproc);

    Ok(ContextMenuHookGuard {
        hwnd,
        installed: true,
    })
}

#[cfg(windows)]
fn resolve_command_verb(context_menu: &IContextMenu, command_offset: usize) -> String {
    let mut buffer = [0u8; 260];
    let result = unsafe {
        context_menu.GetCommandString(
            command_offset,
            GCS_VERBA,
            None,
            PSTR(buffer.as_mut_ptr()),
            buffer.len() as u32,
        )
    };
    if result.is_err() {
        return String::new();
    }

    let len = buffer
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(buffer.len());
    String::from_utf8_lossy(&buffer[..len]).trim().to_string()
}

#[cfg(windows)]
fn make_int_resource_pcstr(value: usize) -> PCSTR {
    PCSTR(value as *const u8)
}

#[cfg(windows)]
fn make_int_resource_pcwstr(value: usize) -> PCWSTR {
    PCWSTR(value as *const u16)
}

#[cfg(windows)]
fn to_wide_null_terminated(value: &str) -> Vec<u16> {
    OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
struct ShellContextMenu {
    _absolute_pidl: PidlGuard,
    context_menu: IContextMenu,
    popup_menu: PopupMenuGuard,
}

#[cfg(windows)]
fn create_shell_context_menu(
    hwnd: HWND,
    path: &str,
    flags: u32,
) -> Result<ShellContextMenu, String> {
    let wide_path = to_wide_null_terminated(path);
    let mut absolute_pidl = null_mut();
    unsafe {
        SHParseDisplayName(
            PCWSTR(wide_path.as_ptr()),
            None::<&IBindCtx>,
            &mut absolute_pidl,
            0,
            None,
        )
        .map_err(|error| format!("Windows Shell 无法解析目标路径 `{}`：{}", path, error))?;
    }
    let absolute_pidl = PidlGuard(absolute_pidl);

    let mut child_pidl = null_mut();
    let parent_folder: IShellFolder = unsafe {
        SHBindToParent(absolute_pidl.as_ptr(), Some(&mut child_pidl))
            .map_err(|error| format!("无法定位目标项所属的 Shell 文件夹：{}", error))?
    };
    let child_pidls = [child_pidl as *const ITEMIDLIST];
    let context_menu: IContextMenu = unsafe {
        parent_folder
            .GetUIObjectOf(hwnd, &child_pidls, None)
            .map_err(|error| format!("无法创建 Windows Shell 右键菜单对象：{}", error))?
    };

    let popup_menu = PopupMenuGuard(
        unsafe { CreatePopupMenu() }
            .map_err(|error| format!("无法创建 Windows Shell 菜单句柄：{}", error))?,
    );

    unsafe {
        context_menu
            .QueryContextMenu(popup_menu.0, 0, COMMAND_ID_FIRST, COMMAND_ID_LAST, flags)
            .ok()
            .map_err(|error| format!("无法填充 Windows Shell 菜单项：{}", error))?;
    }
    Ok(ShellContextMenu {
        _absolute_pidl: absolute_pidl,
        context_menu,
        popup_menu,
    })
}

#[cfg(windows)]
pub(crate) fn can_reveal(owner: &str, path: &str) -> bool {
    let path = std::path::Path::new(path);
    matches!(owner, "main" | "search")
        && path.is_absolute()
        && path.file_name().is_some()
        && path
            .metadata()
            .is_ok_and(|item| item.is_file() || item.is_dir())
}

#[cfg(windows)]
fn insert_reveal(menu: HMENU, label: &str) -> Result<(), String> {
    let count = unsafe { GetMenuItemCount(Some(menu)) };
    for index in 0..count {
        let mut text = [0u16; 256];
        let length = unsafe { GetMenuStringW(menu, index as u32, Some(&mut text), MF_BYPOSITION) };
        let caption = String::from_utf16_lossy(&text[..length as usize]);
        // Shell extensions can add a mnemonic and a tab-separated keyboard shortcut.
        let title = caption
            .split(['(', '\t'])
            .next()
            .unwrap_or_default()
            .replace('&', "");
        if title.trim().eq_ignore_ascii_case(label) {
            return Ok(());
        }
    }
    let label = to_wide_null_terminated(label);
    unsafe {
        InsertMenuW(
            menu,
            u32::from(count > 0),
            MF_BYPOSITION | MF_STRING,
            REVEAL_ID as usize,
            PCWSTR(label.as_ptr()),
        )
    }
    .map_err(|error| format!("无法添加打开所在文件夹菜单项：{error}"))
}

#[cfg(windows)]
fn track_shell_popup(
    window: &tauri::WebviewWindow,
    hwnd: HWND,
    popup_menu: &PopupMenuGuard,
    anchor: Option<tauri::PhysicalPosition<i32>>,
) -> Result<(u32, POINT), String> {
    let mut cursor = POINT::default();
    // File validation and Shell extensions can take long enough for the pointer to move.
    if let Some(point) = anchor {
        cursor = POINT {
            x: point.x,
            y: point.y,
        };
        unsafe { ClientToScreen(hwnd, &mut cursor) }
            .ok()
            .map_err(|error| format!("无法定位 Shell 菜单：{error}"))?;
    } else {
        unsafe { GetCursorPos(&mut cursor) }
            .map_err(|error| format!("无法获取鼠标位置以显示 Shell 菜单：{}", error))?;
    }

    if window.label() == "main" {
        let _ = window.set_always_on_top(false);
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
    } else if !crate::window::search::active(window) {
        return Ok((0, cursor));
    }

    let selected_command = unsafe {
        TrackPopupMenu(
            popup_menu.0,
            TPM_LEFTALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD,
            cursor.x,
            cursor.y,
            Some(0),
            hwnd,
            None,
        )
    }
    .0 as u32;

    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
    }
    Ok((selected_command, cursor))
}

#[cfg(windows)]
fn invoke_shell_command(
    hwnd: HWND,
    context_menu: &IContextMenu,
    cursor: POINT,
    selected_command: u32,
) -> Result<Option<String>, String> {
    if selected_command == 0 {
        return Ok(None);
    }

    let command_offset = selected_command
        .checked_sub(COMMAND_ID_FIRST)
        .ok_or_else(|| "Windows Shell 返回了无效的菜单命令编号。".to_string())?
        as usize;
    let selected_verb = resolve_command_verb(context_menu, command_offset);

    if selected_verb.eq_ignore_ascii_case("rename") {
        return Ok(Some(selected_verb));
    }

    let invoke = CMINVOKECOMMANDINFOEX {
        cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE,
        hwnd,
        lpVerb: make_int_resource_pcstr(command_offset),
        lpParameters: PCSTR(std::ptr::null()),
        lpDirectory: PCSTR(std::ptr::null()),
        nShow: SW_SHOWNORMAL.0,
        dwHotKey: 0,
        hIcon: Default::default(),
        lpTitle: PCSTR(std::ptr::null()),
        lpVerbW: make_int_resource_pcwstr(command_offset),
        lpParametersW: PCWSTR(std::ptr::null()),
        lpDirectoryW: PCWSTR(std::ptr::null()),
        lpTitleW: PCWSTR(std::ptr::null()),
        ptInvoke: cursor,
    };

    unsafe {
        context_menu
            .InvokeCommand((&invoke as *const CMINVOKECOMMANDINFOEX).cast::<CMINVOKECOMMANDINFO>())
    }
    .map_err(|error| format!("执行 Windows Shell 菜单命令失败：{error}"))?;

    Ok(Some(selected_verb))
}

#[cfg(windows)]
fn menu_flags(label: &str) -> Result<u32, String> {
    match label {
        // Rename is implemented by the launchpad's icon editor.
        "main" => Ok(CMF_NORMAL | CMF_CANRENAME),
        "search" => Ok(CMF_NORMAL),
        _ => Err("当前窗口不支持 Shell 右键菜单。".into()),
    }
}

#[cfg(windows)]
#[derive(Debug, PartialEq, Eq)]
enum MenuCompletion {
    RestoreMain,
    HideMain,
    // The search session checks focus after the native menu loop returns.
    Search,
}

#[cfg(windows)]
fn menu_completion(label: &str, result: &Result<MenuSelection, String>) -> MenuCompletion {
    match (label, result) {
        ("main", Ok(MenuSelection::Reveal(_))) => MenuCompletion::HideMain,
        ("main", Ok(MenuSelection::Shell(Some(verb)))) if !verb.eq_ignore_ascii_case("rename") => {
            MenuCompletion::HideMain
        }
        ("main", _) => MenuCompletion::RestoreMain,
        _ => MenuCompletion::Search,
    }
}

#[cfg(windows)]
enum MenuSelection {
    Shell(Option<String>),
    Reveal(String),
}

#[cfg(windows)]
fn show_shell_context_menu_on_main_thread(
    window: &tauri::WebviewWindow,
    path: String,
    anchor: Option<tauri::PhysicalPosition<i32>>,
    reveal_label: Option<String>,
) -> Result<MenuSelection, String> {
    if path.trim().is_empty() {
        return Err("无法打开 Shell 右键菜单：路径为空。".to_string());
    }

    let flags = menu_flags(window.label())?;
    if window.label() == "search" && !crate::window::search::active(window) {
        return Ok(MenuSelection::Shell(None));
    }
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("无法获取菜单宿主窗口句柄：{error}"))?;
    let _com_guard = ComInitGuard::new()?;
    let shell_menu = create_shell_context_menu(hwnd, &path, flags)?;
    if let Some(label) = &reveal_label {
        insert_reveal(shell_menu.popup_menu.0, label)?;
    }
    let _hook_guard = unsafe { install_context_menu_hook(hwnd, &shell_menu.context_menu)? };
    let (command, cursor) = track_shell_popup(window, hwnd, &shell_menu.popup_menu, anchor)?;
    let result = if command == REVEAL_ID && reveal_label.is_some() {
        Ok(MenuSelection::Reveal(path))
    } else {
        invoke_shell_command(hwnd, &shell_menu.context_menu, cursor, command)
            .map(MenuSelection::Shell)
    };
    let app = window.app_handle();
    match menu_completion(window.label(), &result) {
        MenuCompletion::HideMain => crate::hide_main_window(app),
        MenuCompletion::RestoreMain => crate::apply_main_window_runtime_mode(
            app,
            app.state::<crate::MainWindowState>().inner(),
        ),
        MenuCompletion::Search => {}
    }
    result
}

#[cfg(windows)]
pub(crate) async fn show_shell_context_menu(
    window: tauri::WebviewWindow,
    path: String,
    anchor: Option<tauri::PhysicalPosition<i32>>,
    reveal_label: Option<String>,
) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        let result = show_shell_context_menu_on_main_thread(&window, path, anchor, reveal_label);
        let _ = tx.send(result);
    })
    .map_err(|error| format!("无法切回主线程显示 Windows Shell 菜单：{}", error))?;

    tauri::async_runtime::spawn_blocking(move || {
        let selection = rx
            .recv()
            .map_err(|_| "主线程未返回 Windows Shell 菜单结果。".to_string())??;
        match selection {
            MenuSelection::Shell(verb) => Ok(verb),
            MenuSelection::Reveal(path) => tauri_plugin_opener::reveal_item_in_dir(path)
                .map(|()| Some("reveal".into()))
                .map_err(|error| error.to_string()),
        }
    })
    .await
    .map_err(|error| format!("等待 Windows Shell 菜单结果时失败：{}", error))?
}

#[cfg(not(windows))]
pub(crate) async fn show_shell_context_menu(
    _window: tauri::WebviewWindow,
    _path: String,
    _anchor: Option<tauri::PhysicalPosition<i32>>,
    _reveal_label: Option<String>,
) -> Result<Option<String>, String> {
    Err("当前平台不支持 Windows Shell 右键菜单。".to_string())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{AppendMenuW, GetMenuItemID};

    #[test]
    fn reveal_requires_a_search_result_with_a_real_entry_and_parent() {
        let file = std::env::current_exe().unwrap();
        let folder = file.parent().unwrap();
        for owner in ["main", "search"] {
            assert!(can_reveal(owner, file.to_str().unwrap()));
            assert!(can_reveal(owner, folder.to_str().unwrap()));
        }
        for owner in ["file-dialog-search", "settings"] {
            assert!(!can_reveal(owner, file.to_str().unwrap()));
        }
        let missing = folder.join(uuid::Uuid::new_v4().to_string());
        for path in [
            r"C:\",
            "shell:AppsFolder",
            "relative.lnk",
            missing.to_str().unwrap(),
        ] {
            assert!(!can_reveal("main", path));
            assert!(!can_reveal("search", path));
        }
    }

    #[test]
    fn reveal_has_its_own_id_and_keeps_existing_shell_items() {
        for label in ["打开所在文件夹", "Open containing folder"] {
            let menu = PopupMenuGuard(unsafe { CreatePopupMenu() }.unwrap());
            unsafe {
                AppendMenuW(menu.0, MF_STRING, 1, windows::core::w!("Open")).unwrap();
                AppendMenuW(menu.0, MF_STRING, 2, windows::core::w!("Properties")).unwrap();
            }
            insert_reveal(menu.0, label).unwrap();
            insert_reveal(menu.0, label).unwrap();
            unsafe {
                assert_eq!(GetMenuItemCount(Some(menu.0)), 3);
                assert_eq!(GetMenuItemID(menu.0, 0), 1);
                let id = GetMenuItemID(menu.0, 1);
                assert!(id > COMMAND_ID_LAST);
                assert_eq!(id, REVEAL_ID);
                assert_eq!(GetMenuItemID(menu.0, 2), 2);
            }
        }
    }

    #[test]
    fn reveal_does_not_duplicate_an_existing_localized_shell_action() {
        let menu = PopupMenuGuard(unsafe { CreatePopupMenu() }.unwrap());
        unsafe {
            AppendMenuW(
                menu.0,
                MF_STRING,
                3,
                windows::core::w!("打开所在文件夹(&F)\tCtrl+F"),
            )
            .unwrap();
        }
        insert_reveal(menu.0, "打开所在文件夹").unwrap();
        unsafe {
            assert_eq!(GetMenuItemCount(Some(menu.0)), 1);
            assert_eq!(GetMenuItemID(menu.0, 0), 3);
        }
    }

    #[test]
    fn only_the_launchpad_offers_host_managed_rename() {
        assert_eq!(menu_flags("main"), Ok(CMF_NORMAL | CMF_CANRENAME));
        assert_eq!(menu_flags("search"), Ok(CMF_NORMAL));
        assert!(menu_flags("file-dialog-search").is_err());
        assert!(menu_flags("settings").is_err());
    }

    #[test]
    fn cancellation_failure_and_execution_affect_only_the_menu_owner() {
        use MenuCompletion::*;
        for result in [Ok(MenuSelection::Shell(None)), Err("failed".into())] {
            assert_eq!(menu_completion("search", &result), Search);
            assert_eq!(menu_completion("main", &result), RestoreMain);
        }
        let rename = Ok(MenuSelection::Shell(Some("Rename".into())));
        assert_eq!(menu_completion("main", &rename), RestoreMain);
        for executed in [
            Ok(MenuSelection::Shell(Some("properties".into()))),
            Ok(MenuSelection::Shell(Some(String::new()))),
            Ok(MenuSelection::Reveal(r"C:\docs\report.pdf".into())),
        ] {
            assert_eq!(menu_completion("main", &executed), HideMain);
            assert_eq!(menu_completion("search", &executed), Search);
        }
    }
}
