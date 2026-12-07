//! 定位交互磁贴和桌面图标共有的 Explorer 父窗口。

use windows::core::{w, BOOL};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, GetClassNameW, GetClientRect, GetShellWindow, GetWindowLongW,
    GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE, WS_EX_NOREDIRECTIONBITMAP,
};

#[derive(Clone, Copy)]
pub(super) struct DesktopHost {
    pub(super) window: HWND,
    pub(super) layered_children: bool,
}

struct Search {
    shell_pid: u32,
    result: Option<DesktopHost>,
}

fn can_host_tile(has_icons: bool, visible: bool, client: RECT) -> bool {
    has_icons && visible && client.right > client.left && client.bottom > client.top
}

fn process_id(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn inspect(hwnd: HWND, shell_pid: u32) -> Option<DesktopHost> {
    if process_id(hwnd) != shell_pid {
        return None;
    }
    let mut class = [0u16; 16];
    let len = unsafe { GetClassNameW(hwnd, &mut class) };
    if len <= 0 {
        return None;
    }
    let class = &class[..len as usize];
    if class != unsafe { w!("Progman").as_wide() } && class != unsafe { w!("WorkerW").as_wide() } {
        return None;
    }
    let icons = unsafe { FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), None) }.ok()?;
    let mut client = RECT::default();
    unsafe { GetClientRect(hwnd, &mut client) }.ok()?;
    if !can_host_tile(
        process_id(icons) == shell_pid,
        unsafe { IsWindowVisible(hwnd) }.as_bool(),
        client,
    ) {
        return None;
    }
    let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    Some(DesktopHost {
        window: hwnd,
        // 新版桌面使用不带重定向位图的 Progman 与分层子窗口进行合成。
        layered_children: ex_style & WS_EX_NOREDIRECTIONBITMAP.0 != 0,
    })
}

unsafe extern "system" fn inspect_top_level(hwnd: HWND, data: LPARAM) -> BOOL {
    let search = &mut *(data.0 as *mut Search);
    search.result = inspect(hwnd, search.shell_pid);
    search.result.is_none().into()
}

pub(super) fn find() -> Result<DesktopHost, String> {
    let shell = unsafe { GetShellWindow() };
    let shell_pid = process_id(shell);
    if shell_pid == 0 {
        return Err("Explorer desktop window is unavailable".into());
    }
    // Windows 11 的图标通常在 Progman 内。经典布局也可能把它们放在顶层 WorkerW 内。
    if let Some(host) = inspect(shell, shell_pid) {
        return Ok(host);
    }
    let mut search = Search {
        shell_pid,
        result: None,
    };
    unsafe {
        let _ = EnumWindows(
            Some(inspect_top_level),
            LPARAM(&mut search as *mut Search as isize),
        );
    }
    search
        .result
        .ok_or_else(|| "Explorer desktop icon host is unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_wallpaper_workers_and_hidden_explorer_helpers() {
        let desktop = RECT {
            left: 0,
            top: 0,
            right: 2048,
            bottom: 1152,
        };
        assert!(can_host_tile(true, true, desktop));
        assert!(!can_host_tile(false, true, desktop));
        assert!(!can_host_tile(true, false, desktop));
        assert!(!can_host_tile(true, true, RECT::default()));
    }
}
