use super::controls::{handle, is_shell_view, parent, visible};
use super::{
    foreground_matches, layout, location, wake_watcher, window_rect, DialogSession,
    COMPANION_LABEL, DIALOG_LABEL_EVENT, STATE,
};
use crate::window::COMPANION_HEIGHT;
use crate::window_style::build_window_bootstrap_script;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
};

const COMPANION_URL: &str = "index.html?page=file-dialog-search";

pub(super) fn prepare(app: &AppHandle) -> tauri::Result<HWND> {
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
    window.as_ref().show()?;
    window.hwnd()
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
    shell: HWND,
) -> tauri::Result<()> {
    if !STATE
        .lock()
        .is_ok_and(|mut state| state.request_refresh(session))
    {
        return Ok(());
    }
    let raw = hwnd.0 as isize;
    let shell = shell.0 as isize;
    let app = window.app_handle().clone();
    let result = window.with_webview(move |view| {
        if let Err(error) = show(&app, &view, handle(raw), session, handle(shell)) {
            log::warn!("Failed to show file dialog search: {error}");
        }
    });
    if result.is_err() {
        if let Ok(mut state) = STATE.lock() {
            state.cancel_refresh(session);
        }
    }
    result
}

fn show(
    app: &AppHandle,
    view: &tauri::webview::PlatformWebview,
    hwnd: HWND,
    session: DialogSession,
    shell: HWND,
) -> windows_core::Result<()> {
    // Read the latest form size and native coordinates at dispatch time.
    // Events arriving while a refresh is queued need no extra callback.
    let Some(expanded) = STATE
        .lock()
        .ok()
        .and_then(|mut state| state.take_refresh(session))
    else {
        return Ok(());
    };
    let controller = view.controller();
    let mut child = HWND::default();
    let mut rendering = BOOL::default();
    unsafe {
        controller.ParentWindow(&mut child)?;
        if parent(child) != hwnd {
            return Ok(());
        }
        let showing = !visible(hwnd);
        let child_hidden = !visible(child);
        if showing || child_hidden {
            controller.IsVisible(&mut rendering)?;
            if !rendering.as_bool() {
                controller.SetIsVisible(true)?;
            }
        }
        // COM may pump messages. Re-sample the layout and foreground after it.
        let Some(bounds) = current_bounds(app, hwnd, session, shell, expanded) else {
            return Ok(());
        };
        if showing || window_rect(hwnd) != Some(bounds) {
            let (order, flags) = if showing {
                (Some(HWND_TOPMOST), SWP_SHOWWINDOW)
            } else {
                (None, SWP_NOZORDER)
            };
            SetWindowPos(
                hwnd,
                order,
                bounds.left,
                bounds.top,
                bounds.right - bounds.left,
                bounds.bottom - bounds.top,
                SWP_NOACTIVATE | flags,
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

fn current_bounds(
    app: &AppHandle,
    hwnd: HWND,
    session: DialogSession,
    shell: HWND,
    expanded: bool,
) -> Option<RECT> {
    let dialog = &session.target;
    if !foreground_matches(dialog, hwnd, unsafe { GetForegroundWindow() })
        || !dialog.valid()
        || !visible(handle(dialog.filename))
        || !dialog.owns(shell)
        || !is_shell_view(shell)
    {
        return None;
    }
    location::track(session);
    let layout = layout(dialog, shell, expanded);
    let mut state = STATE.lock().ok()?;
    if !state.layout_matches(session, expanded) {
        return None;
    }
    let Some(layout) = layout else {
        state.end_session();
        wake_watcher();
        return None;
    };
    if state.opens_up != Some(layout.opens_up) {
        // Use the already-mounted session listener. Queue the direction before
        // moving the HWND, including when only the compact input is visible.
        state.opens_up = None;
        drop(state);
        let direction = serde_json::json!({
            "sessionId": session.session_id,
            "opensUp": layout.opens_up,
        });
        if let Err(error) = app.emit_to(COMPANION_LABEL, DIALOG_LABEL_EVENT, direction) {
            log::warn!("Failed to publish file dialog search direction: {error}");
            return None;
        }
        let mut state = STATE.lock().ok()?;
        if !state.layout_matches(session, expanded) || state.opens_up.is_some() {
            return None;
        }
        state.opens_up = Some(layout.opens_up);
        drop(state);
        if !foreground_matches(dialog, hwnd, unsafe { GetForegroundWindow() }) {
            return None;
        }
    }
    Some(layout.bounds)
}
