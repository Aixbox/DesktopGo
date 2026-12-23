mod address_bar;
mod companion;
mod controls;

use crate::window::resolve_companion_bounds;
use controls::{
    candidate_pid, handle, identify_dialog, is_shell_view, shell_view, visible, DialogTarget,
};
use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};

const COMPANION_LABEL: &str = "file-dialog-search";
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
    // The form reports its first layout after React has mounted the input.
    expanded: Option<bool>,
}

impl WatchState {
    const fn new() -> Self {
        Self {
            enabled: false,
            session: None,
            expanded: None,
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
        self.expanded = None;
    }

    fn set_expanded(&mut self, id: u32, expanded: bool) {
        if self.session_for(id).is_some() {
            self.expanded = Some(expanded);
        }
    }

    fn session_for(&self, id: u32) -> Option<DialogSession> {
        self.session
            .filter(|session| self.enabled && session.session_id == id)
    }
}

static STATE: Mutex<WatchState> = Mutex::new(WatchState::new());
static NAVIGATION_LOCK: Mutex<()> = Mutex::new(());
static WATCHER: OnceLock<thread::Thread> = OnceLock::new();

pub(crate) fn install(app: &tauri::AppHandle) {
    let handle = app.clone();
    let watcher = thread::Builder::new()
        .name("file-dialog-search-watcher".to_string())
        .spawn(move || watcher_loop(handle))
        .expect("Failed to start standard file dialog watcher");
    let _ = WATCHER.set(watcher.thread().clone());
}

fn wake_watcher() {
    if let Some(watcher) = WATCHER.get() {
        watcher.unpark();
    }
}

pub(crate) fn set_enabled(enabled: bool) {
    if let Ok(mut state) = STATE.lock() {
        state.set_enabled(enabled);
    }
    wake_watcher();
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
        state.set_expanded(session_id, expanded);
    }
    wake_watcher();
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
        thread::park_timeout(Duration::from_millis(180));
        let Ok(state) = STATE.lock() else {
            return;
        };
        let enabled = state.enabled;
        let active = state.session;
        let expanded = state.expanded;
        drop(state);
        if let Some(session) = active {
            if watcher.update(&app, session, expanded) {
                continue;
            }
        }
        if watcher.last_notification.is_some() {
            watcher.hide(&app);
        }
        if enabled {
            watcher.discover(&app);
        } else {
            watcher.retry = None;
        }
    }
}

#[derive(Default)]
struct Watcher {
    next_id: u32,
    last_notification: Option<Instant>,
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
        if let Err(error) = companion::prepare(app) {
            log::warn!("Failed to prepare file dialog search: {error}");
            return;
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
        state.expanded = None;
        drop(state);
        self.notify(app, session);
    }

    fn notify(&mut self, app: &tauri::AppHandle, session: DialogSession) {
        self.last_notification = Some(Instant::now());
        if let Err(error) = app.emit_to(COMPANION_LABEL, DIALOG_LABEL_EVENT, session) {
            log::warn!("Failed to publish file dialog session: {error}");
            self.hide(app);
        }
    }

    fn hide(&mut self, app: &tauri::AppHandle) {
        if let Ok(mut state) = STATE.lock() {
            state.end_session();
        }
        self.last_notification = None;
        self.shell = HWND::default();
        if let Some(window) = app.get_webview_window(COMPANION_LABEL) {
            companion::hide(&window);
            let _ = app.emit_to(
                COMPANION_LABEL,
                DIALOG_LABEL_EVENT,
                Option::<DialogSession>::None,
            );
        }
    }

    fn update(
        &mut self,
        app: &tauri::AppHandle,
        session: DialogSession,
        expanded: Option<bool>,
    ) -> bool {
        let Some(window) = app.get_webview_window(COMPANION_LABEL) else {
            return false;
        };
        let Ok(companion) = window.hwnd() else {
            return false;
        };
        let dialog = &session.target;
        if !foreground_matches(dialog, companion) {
            return false;
        }
        // Navigating can briefly hide or reparent the save edit while replacing
        // the shell view. Keep only an existing bar on the same active host.
        let navigating = visible(companion) && NAVIGATION_LOCK.try_lock().is_err();
        if !dialog.valid() || !visible(handle(dialog.filename)) {
            return navigating && dialog.same_host();
        }
        let Some(expanded) = expanded else {
            // The first event can race listener registration during a cold WebView load.
            if self
                .last_notification
                .is_some_and(|last| last.elapsed() >= Duration::from_secs(1))
            {
                self.notify(app, session);
            }
            return true;
        };
        let Some(bounds) = self.bounds(dialog, expanded) else {
            return navigating && !is_shell_view(self.shell);
        };
        companion::present(&window, companion, session, bounds).is_ok()
    }

    fn bounds(&mut self, dialog: &DialogTarget, expanded: bool) -> Option<RECT> {
        let hwnd = handle(dialog.hwnd);
        let rect = visible_frame(hwnd).or_else(|| window_rect(hwnd))?;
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
        let shell = safe_shell_view(
            window_rect(self.shell)?,
            window_rect(handle(dialog.filename))?,
            window_rect(handle(dialog.ok))?,
        );
        resolve_companion_bounds(rect, info.rcWork, Some(shell), dpi, expanded)
    }
}

fn safe_shell_view(mut view: RECT, filename: RECT, ok: RECT) -> RECT {
    view.bottom = view.bottom.min(filename.top).min(ok.top);
    view
}

// GetWindowRect includes the invisible resize border below the painted dialog.
fn visible_frame(hwnd: HWND) -> Option<RECT> {
    let mut frame = RECT::default();
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut frame).cast(),
            size_of::<RECT>() as u32,
        )
        .ok()?;
    }
    (frame.right > frame.left && frame.bottom > frame.top).then_some(frame)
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
    fn search_stays_above_both_controls_when_the_shell_overlaps_them() {
        let work = RECT {
            right: 1280,
            bottom: 900,
            ..Default::default()
        };
        let filename = RECT {
            top: 760,
            ..Default::default()
        };
        let ok = RECT {
            top: 740,
            ..Default::default()
        };
        for (first, second) in [(filename, ok), (ok, filename)] {
            let shell = safe_shell_view(work, first, second);
            for (expanded, height) in [(false, 60), (true, 280)] {
                let bounds =
                    resolve_companion_bounds(work, work, Some(shell), 120, expanded).unwrap();
                assert_eq!(bounds.bottom, 735);
                assert_eq!(bounds.bottom - bounds.top, height);
            }
        }
    }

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
        assert_eq!(state.expanded, None);
        state.set_expanded(7, true);
        assert_eq!(state.expanded, None);
        state.set_expanded(8, false);
        assert_eq!(state.expanded, Some(false));
        state.set_expanded(8, true);
        assert_eq!(state.expanded, Some(true));
        assert!(state.session_for(8).is_some());
        assert!(state.session_for(7).is_none());
        state.set_enabled(false);
        state.set_enabled(true);
        state.set_expanded(8, true);
        assert_eq!(state.expanded, None);
        assert!(state.session_for(8).is_none());
    }
}
