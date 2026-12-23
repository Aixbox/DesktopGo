mod address_bar;
mod companion;
mod controls;
mod location;

use crate::window::{resolve_companion_layout, CompanionLayout};
use controls::{
    candidate_pid, handle, identify_dialog, is_shell_view, shell_view, visible, DialogTarget,
};
use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tokio::sync::{oneshot, Semaphore};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect, IsWindow};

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
    // Last direction published to this session, including the compact layout.
    opens_up: Option<bool>,
    refresh_pending: bool,
}

impl WatchState {
    const fn new() -> Self {
        Self {
            enabled: false,
            session: None,
            expanded: None,
            opens_up: None,
            refresh_pending: false,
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
        self.opens_up = None;
        self.refresh_pending = false;
    }

    fn set_expanded(&mut self, id: u32, expanded: bool) {
        if self.session_for(id).is_some() {
            // The form may have remounted in the same WebView.
            if self.expanded == Some(expanded) {
                self.opens_up = None;
            }
            self.expanded = Some(expanded);
        }
    }

    fn session_for(&self, id: u32) -> Option<DialogSession> {
        self.session
            .filter(|session| self.enabled && session.session_id == id)
    }

    fn request_refresh(&mut self, session: DialogSession) -> bool {
        if self.session != Some(session) || self.expanded.is_none() || self.refresh_pending {
            return false;
        }
        self.refresh_pending = true;
        true
    }

    fn take_refresh(&mut self, session: DialogSession) -> Option<bool> {
        if self.session != Some(session) || !self.refresh_pending {
            return None;
        }
        self.refresh_pending = false;
        self.expanded
    }

    fn layout_matches(&self, session: DialogSession, expanded: bool) -> bool {
        self.session == Some(session) && self.expanded == Some(expanded)
    }

    fn cancel_refresh(&mut self, session: DialogSession) {
        if self.session == Some(session) {
            self.refresh_pending = false;
        }
    }
}

static STATE: Mutex<WatchState> = Mutex::new(WatchState::new());
static NAVIGATION: Semaphore = Semaphore::const_new(1);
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
    let Some(session) = STATE
        .lock()
        .ok()
        .and_then(|state| state.session_for(session_id))
    else {
        log::info!("File dialog navigation stopped at expired session");
        return Ok("unavailable");
    };
    run_navigation(move || {
        let Ok(companion) = window.hwnd() else {
            log::info!("File dialog navigation stopped at companion handle");
            return "unavailable";
        };
        address_bar::navigate_directory(&session.target, &target_directory, || {
            let active = session_active(session, companion);
            if !active {
                log::info!("File dialog navigation lost foreground or session");
            }
            active
        })
    })
    .await
}

// Icon extraction may have initialized a shared blocking-pool thread as STA.
// UI Automation needs MTA. Admit one request before creating a fresh thread,
// and keep its permit there even if the caller drops the response.
async fn run_navigation(
    navigate: impl FnOnce() -> &'static str + Send + 'static,
) -> Result<&'static str, String> {
    let Ok(permit) = NAVIGATION.try_acquire() else {
        log::info!("File dialog navigation stopped at concurrent request");
        return Ok("unavailable");
    };
    let (send, receive) = oneshot::channel();
    thread::Builder::new()
        .name("file-dialog-navigation".into())
        .spawn(move || {
            let result = navigate();
            drop(permit);
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())
}

fn foreground_matches(target: &DialogTarget, companion: HWND, foreground: HWND) -> bool {
    !foreground.0.is_null()
        && (foreground == handle(target.hwnd) || (foreground == companion && visible(companion)))
}

// GetForegroundWindow can be NULL while focus transfers between windows.
// Only worker threads wait. The first non-null HWND must still belong to this session.
fn settled_foreground(mut read: impl FnMut() -> HWND) -> HWND {
    let deadline = Instant::now() + Duration::from_millis(120);
    loop {
        let foreground = read();
        if !foreground.0.is_null() || Instant::now() >= deadline {
            return foreground;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn session_active(session: DialogSession, companion: HWND) -> bool {
    let foreground = settled_foreground(|| unsafe { GetForegroundWindow() });
    get_file_dialog_search_session() == Some(session)
        && foreground_matches(&session.target, companion, foreground)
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
    companion: HWND,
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
        // WebviewWindow::hwnd() synchronously dispatches to the UI thread. Get
        // it once per session instead of blocking on a round trip for every move.
        let companion = match companion::prepare(app) {
            Ok(hwnd) => hwnd,
            Err(error) => {
                log::warn!("Failed to prepare file dialog search: {error}");
                return;
            }
        };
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
        self.companion = companion;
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
        self.companion = HWND::default();
        self.shell = HWND::default();
        let _ = app.run_on_main_thread(location::clear);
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
        if !unsafe { IsWindow(Some(self.companion)).as_bool() } {
            return false;
        }
        let dialog = &session.target;
        if !session_active(session, self.companion) {
            return false;
        }
        // Navigating can briefly hide or reparent the save edit while replacing
        // the shell view. Keep only an existing bar on the same active host.
        let navigating = visible(self.companion) && NAVIGATION.available_permits() == 0;
        if !dialog.valid() || !visible(handle(dialog.filename)) {
            return navigating && dialog.same_host();
        }
        if expanded.is_none() {
            // The first event can race listener registration during a cold WebView load.
            if self
                .last_notification
                .is_some_and(|last| last.elapsed() >= Duration::from_secs(1))
            {
                self.notify(app, session);
            }
            return true;
        }
        if !dialog.owns(self.shell) || !is_shell_view(self.shell) {
            let Some(shell) = shell_view(handle(dialog.hwnd)) else {
                return navigating;
            };
            if !dialog.owns(shell) {
                return false;
            }
            self.shell = shell;
        }
        companion::present(&window, self.companion, session, self.shell).is_ok()
    }
}

fn layout(dialog: &DialogTarget, shell: HWND, expanded: bool) -> Option<CompanionLayout> {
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
    let shell = safe_shell_view(
        window_rect(shell)?,
        window_rect(handle(dialog.filename))?,
        window_rect(handle(dialog.ok))?,
    );
    resolve_companion_layout(rect, info.rcWork, Some(shell), dpi, expanded)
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
    fn navigation_uses_a_fresh_mta_while_the_blocking_pool_is_sta() {
        use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED,
        };

        // Reproduce reusing an STA icon thread without affecting the test runner.
        let pool = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        pool.block_on(async {
            let sta = tokio::task::spawn_blocking(|| unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
                thread::current().id()
            })
            .await
            .unwrap();
            for _ in 0..3 {
                let result = run_navigation(move || {
                    assert_ne!(thread::current().id(), sta);
                    controls::with_automation(|_| Some("ready")).unwrap()
                })
                .await
                .unwrap();
                assert_eq!(result, "ready");
            }
            tokio::task::spawn_blocking(move || unsafe {
                assert_eq!(thread::current().id(), sta);
                assert_eq!(
                    CoInitializeEx(None, COINIT_MULTITHREADED),
                    RPC_E_CHANGED_MODE
                );
                CoUninitialize();
            })
            .await
            .unwrap();

            let (started, running) = oneshot::channel();
            let (release, wait) = oneshot::channel();
            let first = tokio::spawn(run_navigation(move || {
                started.send(()).unwrap();
                wait.blocking_recv().unwrap();
                "done"
            }));
            running.await.unwrap();
            first.abort();
            assert!(first.await.unwrap_err().is_cancelled());
            let result = run_navigation(|| panic!("duplicate request"))
                .await
                .unwrap();
            release.send(()).unwrap();
            assert_eq!(result, "unavailable");
            let _released = NAVIGATION.acquire().await.unwrap();
        });
    }

    #[test]
    fn a_focus_handoff_waits_only_for_null_and_stops_at_the_first_real_window() {
        let mut windows = [HWND::default(), handle(3), handle(4)].into_iter();
        assert_eq!(settled_foreground(|| windows.next().unwrap()), handle(3));
        assert_eq!(windows.next(), Some(handle(4)));
        assert_eq!(settled_foreground(HWND::default), HWND::default());
    }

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
            for (expanded, height) in [(false, 60), (true, 450)] {
                let layout =
                    resolve_companion_layout(work, work, Some(shell), 120, expanded).unwrap();
                assert!(layout.opens_up);
                assert_eq!(layout.bounds.bottom, 735);
                assert_eq!(layout.bounds.bottom - layout.bounds.top, height);
            }
        }
    }

    pub(super) fn session(session_id: u32) -> DialogSession {
        let target = DialogTarget {
            hwnd: 1,
            process_id: 2,
            kind: "save",
            filename: 3,
            ok: 4,
        };
        DialogSession {
            session_id,
            kind: target.kind,
            target,
        }
    }

    #[test]
    fn location_bursts_share_one_refresh_with_the_latest_form_size() {
        let mut state = WatchState::new();
        let active = session(8);
        state.set_enabled(true);
        state.session = Some(active);
        assert!(!state.request_refresh(active));
        state.set_expanded(8, false);
        state.opens_up = Some(true);
        assert!(state.request_refresh(active));
        state.set_expanded(8, true);
        assert_eq!(state.opens_up, Some(true));
        assert!(!state.request_refresh(active));
        assert_eq!(state.take_refresh(active), Some(true));
        assert_eq!(state.take_refresh(active), None);
        assert!(state.request_refresh(active));
        state.set_enabled(false);
        assert_eq!(state.opens_up, None);
        assert_eq!(state.take_refresh(active), None);
        assert!(!state.layout_matches(active, true));

        state.set_enabled(true);
        let next = session(9);
        state.session = Some(next);
        state.set_expanded(9, false);
        assert!(state.request_refresh(next));
        assert_eq!(state.take_refresh(active), None);
        assert_eq!(state.take_refresh(next), Some(false));
    }

    #[test]
    fn disabling_search_invalidates_the_session_and_delayed_requests() {
        let mut state = WatchState::new();
        assert!(!state.enabled);
        state.set_enabled(true);
        state.session = Some(session(8));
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
