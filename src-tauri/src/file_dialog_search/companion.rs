use super::controls::{handle, parent, visible};
use super::{
    foreground_matches, get_file_dialog_search_session, window_rect, DialogSession, COMPANION_LABEL,
};
use crate::window::COMPANION_HEIGHT;
use crate::window_style::build_window_bootstrap_script;
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
};

const COMPANION_URL: &str = "index.html?page=file-dialog-search";

pub(super) fn prepare(app: &AppHandle) -> tauri::Result<()> {
    let window = match app.get_webview_window(COMPANION_LABEL) {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            COMPANION_LABEL,
            tauri::WebviewUrl::App(COMPANION_URL.into()),
        )
        .title("DesktopGo 文件搜索")
        .inner_size(560.0, f64::from(COMPANION_HEIGHT))
        .background_color(tauri::utils::config::Color(0, 0, 0, 0))
        .transparent(true)
        .shadow(false)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        .initialization_script(build_window_bootstrap_script(app, false))
        .build()?,
    };
    // Wake Wry's child HWND and controller while the top-level window is still hidden.
    window.as_ref().show()
}

pub(super) fn hide(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            );
        }
    }
    let _ = window.as_ref().hide();
}

pub(super) fn present(
    window: &WebviewWindow,
    hwnd: HWND,
    session: DialogSession,
    bounds: RECT,
) -> tauri::Result<()> {
    let raw = hwnd.0 as isize;
    window.with_webview(move |view| {
        let hwnd = handle(raw);
        if get_file_dialog_search_session() != Some(session)
            || !foreground_matches(&session.target, hwnd, unsafe { GetForegroundWindow() })
        {
            return;
        }
        if let Err(error) = show(&view, hwnd, bounds) {
            log::warn!("Failed to show file dialog search: {error}");
        }
    })
}

fn show(
    view: &tauri::webview::PlatformWebview,
    hwnd: HWND,
    bounds: RECT,
) -> windows_core::Result<()> {
    let controller = view.controller();
    let mut child = HWND::default();
    let mut rendering = BOOL::default();
    unsafe {
        controller.ParentWindow(&mut child)?;
        if parent(child) != hwnd {
            return Ok(());
        }
        controller.IsVisible(&mut rendering)?;
        if !rendering.as_bool() {
            controller.SetIsVisible(true)?;
        }
        if !visible(hwnd) || window_rect(hwnd) != Some(bounds) {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                bounds.left,
                bounds.top,
                bounds.right - bounds.left,
                bounds.bottom - bounds.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )?;
        }
        // IsWindowVisible on the parent alone misses a hidden WebView host.
        if !visible(child) {
            SetWindowPos(
                child,
                None,
                0,
                0,
                0,
                0,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            )?;
        }
    }
    Ok(())
}
