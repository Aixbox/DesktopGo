use std::cell::RefCell;
use std::ffi::OsStr;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::ptr::null_mut;

use super::process::{self, Request};
use windows::core::{w, Interface, PCSTR, PCWSTR, PSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
use windows::Win32::System::DataExchange::GetClipboardOwner;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Ole::{OleFlushClipboard, OleInitialize, OleUninitialize};
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHBindToParent, SHParseDisplayName,
    CMF_CANRENAME, CMF_NORMAL, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX,
    GCS_VERBA, SEE_MASK_NOASYNC,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    GetForegroundWindow, GetMenuItemCount, GetMenuStringW, GetWindowThreadProcessId, InsertMenuW,
    IsWindowVisible, PostMessageW, RegisterClassW, SetForegroundWindow, ShowWindow, TrackPopupMenu,
    HMENU, MF_BYPOSITION, MF_STRING, SW_SHOWNOACTIVATE, SW_SHOWNORMAL, TPM_LEFTALIGN,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
    WM_NULL, WNDCLASSW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

const COMMAND_ID_FIRST: u32 = 1;
const COMMAND_ID_LAST: u32 = 0x7FFF;
const REVEAL_ID: u32 = COMMAND_ID_LAST + 1;
const CMIC_MASK_UNICODE: u32 = 0x0000_4000;

// This window and all extension callbacks belong to the helper's STA. Never
// set a cross-process owner: doing so would attach the two input queues.
struct MenuWindow(HWND);

impl Drop for MenuWindow {
    fn drop(&mut self) {
        MENU_HANDLER.take();
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

impl MenuWindow {
    fn new(point: POINT) -> Result<Self, String> {
        unsafe {
            let class = WNDCLASSW {
                hInstance: HINSTANCE(GetModuleHandleW(None).map_err(|e| e.to_string())?.0),
                lpszClassName: w!("DesktopGo.ShellMenuHost"),
                lpfnWndProc: Some(menu_window_proc),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                return Err(windows::core::Error::from_win32().to_string());
            }
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                class.lpszClassName,
                w!("DesktopGo Shell Menu"),
                WS_POPUP,
                point.x,
                point.y,
                0,
                0,
                None,
                None,
                Some(class.hInstance),
                None,
            )
        }
        .map(Self)
        .map_err(|e| format!("无法创建菜单宿主窗口：{e}"))
    }

    fn track(&self, popup: HMENU, point: POINT) -> u32 {
        unsafe {
            let _ = ShowWindow(self.0, SW_SHOWNOACTIVATE);
            let _ = SetForegroundWindow(self.0);
            let selected = TrackPopupMenu(
                popup,
                TPM_LEFTALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD,
                point.x,
                point.y,
                Some(0),
                self.0,
                None,
            );
            let _ = PostMessageW(Some(self.0), WM_NULL, WPARAM(0), LPARAM(0));
            selected.0 as u32
        }
    }
}

pub(super) fn show(request: Request) -> Result<Option<String>, String> {
    if request.path.trim().is_empty() || request.path.contains('\0') {
        return Err("Windows 菜单目标路径无效。".into());
    }
    let flags = menu_flags(&request.label)?;
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    unsafe { OleInitialize(None) }.map_err(|e| format!("无法初始化菜单 OLE 环境：{e}"))?;
    let _ole = OleApartment;
    let point = POINT {
        x: request.x,
        y: request.y,
    };
    let host = MenuWindow::new(point)?;
    let menu = create_shell_context_menu(host.0, &request.path, flags)?;
    let reveal = request.reveal_label.filter(|label| {
        !label.trim().is_empty() && super::can_reveal(&request.label, &request.path)
    });
    if let Some(label) = &reveal {
        insert_reveal(menu.popup_menu.0, label)?;
    }
    MENU_HANDLER.set(MenuHandler::new(&menu.context_menu));
    let previous = HWND(request.foreground as _);
    if previous.is_invalid()
        || unsafe { GetForegroundWindow() } != previous
        || !unsafe { IsWindowVisible(HWND(request.source as _)) }.as_bool()
    {
        return Ok(None);
    }
    process::ready(host.0)?;
    let command = host.track(menu.popup_menu.0, point);
    if command != 0 {
        process::invoking()?;
    }
    if command == REVEAL_ID && reveal.is_some() {
        return tauri_plugin_opener::reveal_item_in_dir(request.path)
            .map(|()| Some("reveal".into()))
            .map_err(|error| error.to_string());
    }
    let result = invoke_shell_command(host.0, &menu.context_menu, point, command);
    if (command == 0 || matches!(&result, Ok(Some(verb)) if verb.eq_ignore_ascii_case("rename")))
        && unsafe { GetForegroundWindow() } == host.0
    {
        unsafe {
            let _ = SetForegroundWindow(previous);
        }
    }
    result
}

struct PopupMenuGuard(HMENU);

impl Drop for PopupMenuGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.0);
        }
    }
}

struct PidlGuard(*mut ITEMIDLIST);

impl PidlGuard {
    fn as_ptr(&self) -> *const ITEMIDLIST {
        self.0 as *const ITEMIDLIST
    }
}

impl Drop for PidlGuard {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_null() {
                CoTaskMemFree(Some(self.0 as *const _));
            }
        }
    }
}

struct OleApartment;

impl Drop for OleApartment {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

// Shell verbs can put a delayed-rendering OLE object on the clipboard. Render
// it before the helper exits, but never flush another application's clipboard.
fn persist_clipboard() {
    unsafe {
        if let Ok(owner) = GetClipboardOwner() {
            let mut pid = 0;
            GetWindowThreadProcessId(owner, Some(&mut pid));
            if pid == std::process::id() {
                let _ = OleFlushClipboard();
            }
        }
    }
}

thread_local! {
    // One helper owns one menu. Release the borrow before dispatching into COM,
    // which can synchronously pump more window messages.
    static MENU_HANDLER: RefCell<Option<MenuHandler>> = const { RefCell::new(None) };
}

#[derive(Clone)]
enum MenuHandler {
    V3(IContextMenu3),
    V2(IContextMenu2),
}

impl MenuHandler {
    fn new(menu: &IContextMenu) -> Option<Self> {
        menu.cast()
            .map(Self::V3)
            .or_else(|_| menu.cast().map(Self::V2))
            .ok()
    }

    unsafe fn dispatch(self, msg: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
        let mut result = LRESULT(0);
        match self {
            Self::V3(menu) => menu
                .HandleMenuMsg2(msg, wparam, lparam, Some(&mut result))
                .ok()?,
            Self::V2(menu) => menu.HandleMenuMsg(msg, wparam, lparam).ok()?,
        }
        Some(result)
    }
}

unsafe extern "system" fn menu_window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
    ) {
        if let Some(result) = MENU_HANDLER
            .with_borrow(Clone::clone)
            .and_then(|menu| menu.dispatch(msg, wparam, lparam))
        {
            return result;
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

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

fn make_int_resource_pcstr(value: usize) -> PCSTR {
    PCSTR(value as *const u8)
}

fn make_int_resource_pcwstr(value: usize) -> PCWSTR {
    PCWSTR(value as *const u16)
}

fn to_wide_null_terminated(value: &str) -> Vec<u16> {
    OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

struct ShellContextMenu {
    _absolute_pidl: PidlGuard,
    context_menu: IContextMenu,
    popup_menu: PopupMenuGuard,
}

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
        // This short-lived host cannot service deferred Shell activation after it exits.
        fMask: CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE | SEE_MASK_NOASYNC,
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

    persist_clipboard();
    Ok(Some(selected_verb))
}

fn menu_flags(label: &str) -> Result<u32, String> {
    match label {
        // Rename is implemented by the launchpad's icon editor.
        "main" => Ok(CMF_NORMAL | CMF_CANRENAME),
        "search" => Ok(CMF_NORMAL),
        _ => Err("当前窗口不支持 Shell 右键菜单。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{AppendMenuW, GetMenuItemID};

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
}
