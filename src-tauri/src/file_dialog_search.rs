mod address_bar;
mod controls;

use crate::window::{resolve_companion_bounds, COMPANION_HEIGHT};
use controls::{
    candidate_pid, handle, identify_dialog, is_shell_view, shell_view, visible, DialogTarget,
};
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, SetWindowPos, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
};

const COMPANION_LABEL: &str = "file-dialog-search";
const COMPANION_URL: &str = "index.html?page=file-dialog-search";
const DIALOG_LABEL_EVENT: &str = "desktopgo:file-dialog-session";

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogSession {
    session_id: u32,
    kind: &'static str,
    #[serde(skip)]
    target: DialogTarget,
}

struct WatchState {
    enabled: bool,
    session: Option<DialogSession>,
    expanded: bool,
}

impl WatchState {
    const fn new() -> Self {
        Self {
            enabled: false,
            session: None,
            expanded: false,
        }
    }

    fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        if !enabled {
            self.end_session();
        }
    }

    fn end_session(&mut self) {
        self.session = None;
        self.expanded = false;
    }

    fn session_for(&self, id: u32) -> Option<DialogSession> {
        self.session
            .filter(|session| self.enabled && session.session_id == id)
    }
}

static STATE: Mutex<WatchState> = Mutex::new(WatchState::new());
static NAVIGATION_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn install(app: &tauri::AppHandle) {
    let handle = app.clone();
    std::thread::Builder::new()
        .name("file-dialog-search-watcher".to_string())
        .spawn(move || watcher_loop(handle))
        .expect("Failed to start standard file dialog watcher");
}

pub(crate) fn set_enabled(enabled: bool) {
    if let Ok(mut state) = STATE.lock() {
        state.set_enabled(enabled);
    }
}

#[tauri::command]
pub(crate) fn get_file_dialog_search_session() -> Option<DialogSession> {
    STATE.lock().ok()?.session
}

#[tauri::command]
pub(crate) fn set_file_dialog_search_expanded(
    window: tauri::WebviewWindow,
    session_id: u32,
    expanded: bool,
) {
    if window.label() != COMPANION_LABEL {
        return;
    }
    if let Ok(mut state) = STATE.lock() {
        if state.session_for(session_id).is_some() {
            state.expanded = expanded;
        }
    }
}

#[tauri::command]
pub(crate) async fn navigate_file_dialog_directory(
    window: tauri::WebviewWindow,
    session_id: u32,
    target_directory: String,
) -> Result<&'static str, String> {
    if window.label() != COMPANION_LABEL {
        return Ok("unavailable");
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(_navigation) = NAVIGATION_LOCK.try_lock() else {
            return "unavailable";
        };
        let Some(session) = STATE
            .lock()
            .ok()
            .and_then(|state| state.session_for(session_id))
        else {
            return "unavailable";
        };
        let Ok(companion) = window.hwnd() else {
            return "unavailable";
        };
        address_bar::navigate_directory(&session.target, &target_directory, || {
            get_file_dialog_search_session() == Some(session)
                && foreground_matches(&session.target, companion)
        })
    })
    .await
    .map_err(|error| error.to_string())
}

fn foreground_matches(target: &DialogTarget, companion: HWND) -> bool {
    let foreground = unsafe { GetForegroundWindow() };
    foreground == handle(target.hwnd) || (foreground == companion && visible(companion))
}

fn watcher_loop(app: tauri::AppHandle) {
    let mut watcher = Watcher::default();
    loop {
        std::thread::sleep(Duration::from_millis(180));
        let Ok(state) = STATE.lock() else {
            return;
        };
        let enabled = state.enabled;
        let active = state.session;
        let expanded = state.expanded;
        drop(state);
        if !enabled && watcher.shown.is_none() {
            continue;
        }
        if let Some(session) = active {
            if watcher.update(&app, session, expanded) {
                continue;
            }
        }
        if watcher.shown.is_some() || active.is_some() {
            watcher.hide(&app);
        }
        if enabled {
            watcher.discover(&app);
        }
    }
}

#[derive(Default)]
struct Watcher {
    next_id: u32,
    shown: Option<RECT>,
    shell: HWND,
    retry: Option<(HWND, u32, Instant)>,
}

impl Watcher {
    fn discover(&mut self, app: &tauri::AppHandle) {
        let foreground = unsafe { GetForegroundWindow() };
        let Some(pid) = candidate_pid(foreground) else {
            self.retry = None;
            return;
        };
        if self.retry.is_some_and(|(window, process, until)| {
            window == foreground && process == pid && Instant::now() < until
        }) {
            return;
        }
        // Shell controls can be created later than the top-level dialog.
        self.retry = Some((foreground, pid, Instant::now() + Duration::from_secs(1)));
        let Some(target) = identify_dialog(foreground) else {
            return;
        };
        if unsafe { GetForegroundWindow() } != foreground {
            return;
        }
        if app.get_webview_window(COMPANION_LABEL).is_none() {
            let result = tauri::WebviewWindowBuilder::new(
                app,
                COMPANION_LABEL,
                tauri::WebviewUrl::App(COMPANION_URL.into()),
            )
            .title("DesktopGo 文件搜索")
            .inner_size(640.0, f64::from(COMPANION_HEIGHT))
            .background_color(tauri::utils::config::Color(0, 0, 0, 0))
            .transparent(true)
            .shadow(false)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focused(false)
            .visible(false)
            .build();
            if result.is_err() {
                return;
            }
        }
        self.next_id = self.next_id.wrapping_add(1);
        let session = DialogSession {
            session_id: self.next_id,
            kind: target.kind,
            target,
        };
        if !target.valid() || unsafe { GetForegroundWindow() } != foreground {
            return;
        }
        let Ok(mut state) = STATE.lock() else {
            return;
        };
        if !state.enabled {
            return;
        }
        state.session = Some(session);
        state.expanded = false;
        drop(state);
        if self.update(app, session, false) {
            let _ = app.emit_to(COMPANION_LABEL, DIALOG_LABEL_EVENT, session);
        } else {
            self.hide(app);
        }
    }

    fn hide(&mut self, app: &tauri::AppHandle) {
        if let Ok(mut state) = STATE.lock() {
            state.end_session();
        }
        self.shell = HWND::default();
        if self.shown.take().is_some() {
            if let Some(window) = app.get_webview_window(COMPANION_LABEL) {
                // Keep both transitions native. The WebView was built hidden, so
                // Tauri's cached visibility can still be false after SWP_SHOWWINDOW.
                if let Ok(hwnd) = window.hwnd() {
                    unsafe {
                        let _ = SetWindowPos(
                            hwnd,
                            None,
                            0,
                            0,
                            0,
                            0,
                            SWP_HIDEWINDOW
                                | SWP_NOACTIVATE
                                | SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_NOZORDER,
                        );
                    }
                }
                let _ = app.emit_to(
                    COMPANION_LABEL,
                    DIALOG_LABEL_EVENT,
                    Option::<DialogSession>::None,
                );
            }
        }
    }

    fn update(&mut self, app: &tauri::AppHandle, session: DialogSession, expanded: bool) -> bool {
        let Some(window) = app.get_webview_window(COMPANION_LABEL) else {
            return false;
        };
        let Ok(companion) = window.hwnd() else {
            return false;
        };
        let dialog = &session.target;
        if !foreground_matches(dialog, companion) || !dialog.valid() {
            return false;
        }
        // Replacing the shell view can briefly hide the filename edit and file list.
        // Only keep a previously placed bar during an active navigation transaction.
        if self.shown.is_some()
            && NAVIGATION_LOCK.try_lock().is_err()
            && (!visible(handle(dialog.filename)) || !is_shell_view(self.shell))
        {
            return true;
        }
        if !visible(handle(dialog.filename)) {
            return false;
        }
        let Some(bounds) = self.bounds(dialog, expanded) else {
            return false;
        };
        let already_visible = visible(companion);
        if self.shown == Some(bounds) && already_visible {
            return true;
        }
        if get_file_dialog_search_session() != Some(session)
            || !foreground_matches(dialog, companion)
        {
            return false;
        }
        // Showing the companion must leave native filename typing uninterrupted.
        let mut flags = SWP_NOACTIVATE | SWP_NOZORDER;
        if !already_visible {
            flags |= SWP_SHOWWINDOW;
        }
        let result = unsafe {
            SetWindowPos(
                companion,
                None,
                bounds.left,
                bounds.top,
                bounds.right - bounds.left,
                bounds.bottom - bounds.top,
                flags,
            )
        };
        if result.is_ok() {
            self.shown = Some(bounds);
        }
        result.is_ok()
    }

    fn bounds(&mut self, dialog: &DialogTarget, expanded: bool) -> Option<RECT> {
        let hwnd = handle(dialog.hwnd);
        let rect = window_rect(hwnd)?;
        let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let (mut dpi, mut vertical) = (0, 0);
        unsafe {
            GetMonitorInfoW(monitor, &mut info).ok().ok()?;
            GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut vertical).ok()?;
        }
        if !dialog.owns(self.shell) || !is_shell_view(self.shell) {
            self.shell = shell_view(hwnd)?;
            if !dialog.owns(self.shell) {
                return None;
            }
        }
        let shell = window_rect(self.shell).filter(|view| {
            window_rect(handle(dialog.filename)).is_some_and(|filename| view.bottom <= filename.top)
        });
        resolve_companion_bounds(rect, info.rcWork, shell, dpi, expanded)
    }
}

fn window_rect(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    unsafe {
        GetWindowRect(hwnd, &mut rect).ok()?;
    }
    Some(rect)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabling_search_invalidates_the_session_and_delayed_requests() {
        let mut state = WatchState::new();
        assert!(!state.enabled);
        state.set_enabled(true);
        let target = DialogTarget {
            hwnd: 1,
            process_id: 2,
            kind: "save",
            filename: 3,
            ok: 4,
        };
        state.session = Some(DialogSession {
            session_id: 8,
            kind: target.kind,
            target,
        });
        state.expanded = true;
        assert!(state.session_for(8).is_some());
        assert!(state.session_for(7).is_none());
        state.set_enabled(false);
        assert!(!state.expanded);
        state.set_enabled(true);
        assert!(state.session_for(8).is_none());
    }
}
