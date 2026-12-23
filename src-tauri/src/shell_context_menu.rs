#[cfg(windows)]
mod native;
#[cfg(windows)]
mod process;

#[cfg(windows)]
pub(crate) use process::run_helper;
#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
use windows::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::ClientToScreen,
    UI::WindowsAndMessaging::{
        GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId, IsWindowVisible,
    },
};

#[cfg(windows)]
static MAIN_MENU: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
#[cfg(windows)]
static SEARCH_MENU: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[cfg(windows)]
pub(crate) fn main_menu_active() -> bool {
    MAIN_MENU.available_permits() == 0
}

#[cfg(windows)]
fn screen_point(hwnd: HWND, anchor: Option<tauri::PhysicalPosition<i32>>) -> Result<POINT, String> {
    if let Some(point) = anchor {
        let mut cursor = POINT {
            x: point.x,
            y: point.y,
        };
        unsafe { ClientToScreen(hwnd, &mut cursor) }
            .ok()
            .map_err(|error| format!("无法定位 Shell 菜单：{error}"))?;
        Ok(cursor)
    } else {
        let mut cursor = POINT::default();
        unsafe { GetCursorPos(&mut cursor) }
            .map_err(|error| format!("无法获取 Shell 菜单位置：{error}"))?;
        Ok(cursor)
    }
}

#[cfg(windows)]
pub(crate) async fn show_shell_context_menu(
    window: tauri::WebviewWindow,
    path: String,
    anchor: Option<tauri::PhysicalPosition<i32>>,
    reveal_label: Option<String>,
) -> Result<Option<String>, String> {
    let slot = match window.label() {
        "main" => &MAIN_MENU,
        "search" => &SEARCH_MENU,
        _ => return Err("当前窗口不支持 Shell 右键菜单。".into()),
    };
    let _permit = slot.try_acquire().map_err(|_| "已有菜单正在处理中。")?;
    if window.label() == "search" && !crate::window::search::active(&window) {
        return Ok(None);
    }
    let (source, point) = {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return Ok(None);
        }
        (hwnd.0 as isize, screen_point(hwnd, anchor)?)
    };
    let request = process::Request {
        label: window.label().into(),
        path,
        reveal_label,
        x: point.x,
        y: point.y,
        foreground: unsafe { GetForegroundWindow() }.0 as isize,
        source,
    };
    let result = process::show(&request).await;
    if let Err(error) = &result {
        log::warn!("Shell menu helper failed ({}): {error}", window.label());
    }
    // The host may have been closed or recreated while the helper was active.
    if window
        .hwnd()
        .is_ok_and(|hwnd| hwnd.0 as isize == source && unsafe { IsWindowVisible(hwnd) }.as_bool())
    {
        let app = window.app_handle();
        match menu_completion(window.label(), &result, should_dismiss_after_blur(app)) {
            MenuCompletion::HideMain => crate::hide_main_window(app),
            MenuCompletion::RestoreMain => crate::apply_main_window_runtime_mode(
                app,
                app.state::<crate::MainWindowState>().inner(),
            ),
            MenuCompletion::Search => {}
        }
    }
    result
}

#[cfg(windows)]
fn should_dismiss_after_blur(app: &tauri::AppHandle) -> bool {
    // The helper took focus while the usual blur handler was suspended. If the
    // user dismissed it by switching apps, there won't be another blur event.
    let state = app.state::<crate::MainWindowState>();
    if crate::window_style::main_window_persistent_enabled(&state)
        || crate::window_style::main_window_desktop_tile_enabled(&state)
    {
        return false;
    }
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
    }
    pid != 0 && pid != std::process::id()
}

#[cfg(windows)]
fn can_reveal(owner: &str, path: &str) -> bool {
    let path = std::path::Path::new(path);
    matches!(owner, "main" | "search")
        && path.is_absolute()
        && path.file_name().is_some()
        && path
            .metadata()
            .is_ok_and(|item| item.is_file() || item.is_dir())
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
fn menu_completion(
    label: &str,
    result: &Result<Option<String>, String>,
    dismissed: bool,
) -> MenuCompletion {
    match (label, result) {
        ("main", Ok(Some(verb))) if !verb.eq_ignore_ascii_case("rename") => {
            MenuCompletion::HideMain
        }
        ("main", Ok(None) | Err(_)) if dismissed => MenuCompletion::HideMain,
        ("main", _) => MenuCompletion::RestoreMain,
        _ => MenuCompletion::Search,
    }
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
    fn cancellation_failure_and_execution_affect_only_the_menu_owner() {
        use MenuCompletion::*;
        for result in [Ok(None), Err("failed".into())] {
            assert_eq!(menu_completion("search", &result, true), Search);
            assert_eq!(menu_completion("main", &result, false), RestoreMain);
            assert_eq!(menu_completion("main", &result, true), HideMain);
        }
        let rename = Ok(Some("Rename".into()));
        assert_eq!(menu_completion("main", &rename, false), RestoreMain);
        for executed in [
            Ok(Some("properties".into())),
            Ok(Some(String::new())),
            Ok(Some("reveal".into())),
        ] {
            assert_eq!(menu_completion("main", &executed, false), HideMain);
            assert_eq!(menu_completion("search", &executed, false), Search);
        }
    }
}
