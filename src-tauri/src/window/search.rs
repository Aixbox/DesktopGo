//! The global shortcut owns a single independent, initially hidden WebView.

use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use super::{build_window_bootstrap_script, clamp_to_work_area, window_size_with_shadow};
use crate::window_geometry::{center_position_in_layout, resolve_display_layout};
use crate::DisplayLayout;

const LABEL: &str = "search";
const DEACTIVATED: &str = "search:deactivated";
const WIDTH: f64 = 640.0;
const INPUT_HEIGHT: f64 = 52.0;
const EXPANDED_HEIGHT: f64 = 576.0;

#[cfg(windows)]
mod pending_focus;

#[derive(Default)]
pub(crate) struct SearchWindowState {
    request: Mutex<OpenRequest>,
    build: Mutex<()>,
}

#[derive(Default)]
struct OpenRequest {
    session: u32,
    phase: Reveal,
}

#[derive(Default, PartialEq)]
enum Reveal {
    #[default]
    Idle,
    Pending,
    Claimed,
}

#[derive(Debug, PartialEq)]
enum ShortcutAction {
    Open,
    Close(u32),
}

impl OpenRequest {
    fn toggle(&mut self, visible: bool) -> ShortcutAction {
        // A second gesture can precede either the page's claim or its show IPC.
        if visible || self.phase != Reveal::Idle {
            self.phase = Reveal::Idle;
            return ShortcutAction::Close(self.session);
        }
        self.session += 1;
        self.phase = Reveal::Pending;
        ShortcutAction::Open
    }

    fn claim(&mut self) -> Option<u32> {
        if self.phase != Reveal::Pending {
            return None;
        }
        self.phase = Reveal::Claimed;
        Some(self.session)
    }

    fn dismiss(&mut self, session: u32) -> bool {
        if self.session != session {
            return false;
        }
        self.phase = Reveal::Idle;
        true
    }

    fn consume(&mut self, session: Option<u32>) -> bool {
        // An older cached page calls show directly, including on first load.
        // Only a real shortcut can grant a reveal, and it is valid just once.
        session.is_none_or(|id| id == self.session)
            && std::mem::take(&mut self.phase) != Reveal::Idle
    }
}

impl SearchWindowState {
    fn request(&self) -> MutexGuard<'_, OpenRequest> {
        self.request
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }
}

// Run on the window thread, alongside the synchronous reveal command. The
// topmost search can be visible without ever owning the Windows foreground.
pub(crate) fn toggle_search_window(app: &AppHandle) {
    let state = app.state::<SearchWindowState>();
    let window = app.get_webview_window(LABEL);
    let visible = window
        .as_ref()
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    let action = state.request().toggle(visible);
    let Some(window) = window else {
        if action == ShortcutAction::Open {
            warm(app);
        }
        return;
    };
    let result = match action {
        ShortcutAction::Open => window.emit_to(LABEL, "search:open", ()),
        ShortcutAction::Close(session) => window
            .hide()
            .and_then(|()| window.emit_to(LABEL, "search:closed", session)),
    };
    if let Err(error) = result {
        if action == ShortcutAction::Open {
            state.request().phase = Reveal::Idle;
        }
        log::error!("Failed to toggle DesktopGo search: {error}");
    }
}

pub(crate) fn warm(app: &AppHandle) {
    let session = app.state::<SearchWindowState>().request().session;
    let app = app.clone();
    // Building a WebView inside the main event loop can block it.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = prepare(&app) {
            app.state::<SearchWindowState>().request().dismiss(session);
            log::error!("Failed to prepare DesktopGo search: {error}");
        }
    });
}

// The wakeup event can arrive before the WebView has installed its listener.
// Claim the same request on registration and on subsequent wakeups. It is only
// consumed by show_search_window once the input and blur listener are ready.
#[tauri::command]
pub(crate) fn take_search_window_request(
    window: WebviewWindow,
    state: tauri::State<'_, SearchWindowState>,
) -> Option<u32> {
    if window.label() != LABEL {
        return None;
    }
    state.request().claim()
}

fn prepare(app: &AppHandle) -> tauri::Result<()> {
    // Startup warmup and the first shortcut must share a single hidden window.
    let state = app.state::<SearchWindowState>();
    let _guard = state
        .build
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some(window) = app.get_webview_window(LABEL) {
        if state.request().phase == Reveal::Pending {
            window.emit_to(LABEL, "search:open", ())?;
        }
        return Ok(());
    }

    let (width, height) = window_size_with_shadow(WIDTH, INPUT_HEIGHT);
    let window = tauri::WebviewWindowBuilder::new(
        app,
        LABEL,
        tauri::WebviewUrl::App("index.html?page=search".into()),
    )
    .title("DesktopGo Search")
    .initialization_script(build_window_bootstrap_script(app, false))
    .inner_size(width, height)
    .background_color(tauri::utils::config::Color(0, 0, 0, 0))
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build()?;
    super::panel::apply_frame(&window);
    #[cfg(not(windows))]
    {
        let app = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Focused(false)) {
                let session = app.state::<SearchWindowState>().request().session;
                let _ = app.emit_to(LABEL, DEACTIVATED, session);
            }
        });
    }
    Ok(())
}

enum Placement {
    Show,
    Expand,
    Collapse,
}

fn bounds(
    layout: &DisplayLayout,
    placement: Placement,
) -> (PhysicalSize<u32>, Option<PhysicalPosition<i32>>) {
    let scale = f64::from(layout.scale_milli) / 1000.0;
    let size_for = |height| {
        let (width, height) = window_size_with_shadow(WIDTH, height);
        let size = tauri::LogicalSize::new(width, height).to_physical::<u32>(scale);
        let (width, height) = clamp_to_work_area(size.width, size.height, layout);
        PhysicalSize::new(width, height)
    };

    match placement {
        Placement::Show => {
            // Anchor the input at the top of the centered results, without reserving their space.
            let full = size_for(EXPANDED_HEIGHT);
            let (x, y) = center_position_in_layout(layout, full.width, full.height);
            (size_for(INPUT_HEIGHT), Some(PhysicalPosition::new(x, y)))
        }
        Placement::Expand => (size_for(EXPANDED_HEIGHT), None),
        Placement::Collapse => (size_for(INPUT_HEIGHT), None),
    }
}

fn place(window: &WebviewWindow, placement: Placement) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    if matches!(placement, Placement::Show) && window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    let layout = resolve_display_layout(window).ok_or("Failed to locate the search display")?;
    let (size, position) = bounds(&layout, placement);
    window.set_size(size).map_err(|error| error.to_string())?;
    if let Some(position) = position {
        window
            .set_position(position)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_search_window_expanded(
    window: WebviewWindow,
    state: tauri::State<'_, SearchWindowState>,
    session: Option<u32>,
    expanded: bool,
) -> Result<(), String> {
    if session.is_some_and(|id| id != state.request().session) {
        return Ok(());
    }
    let placement = if expanded {
        Placement::Expand
    } else {
        Placement::Collapse
    };
    place(&window, placement)
}

// The input and the reopen listener are mounted before the first reveal.
#[tauri::command]
pub(crate) fn show_search_window(
    window: WebviewWindow,
    state: tauri::State<'_, SearchWindowState>,
    session: Option<u32>,
) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    if !state.request().consume(session) {
        log::debug!("Ignored search reveal without a shortcut request");
        return Ok(false);
    }
    place(&window, Placement::Show)?;
    #[cfg(windows)]
    let hwnd = activation::watch(&window, session.unwrap_or_default())?;
    window.show().map_err(|error| error.to_string())?;
    super::yield_launchpad_focus_to_search(&window.state::<crate::MainWindowState>());
    #[cfg(windows)]
    if pending_focus::begin(hwnd) {
        focus_webview(&window)?;
    }
    #[cfg(not(windows))]
    {
        super::activate_webview_window(&window)?;
        focus_webview(&window)?;
    }
    Ok(true)
}

// Move focus into the WebView, not tao's top-level set_focus (which can send Alt).
fn focus_webview(window: &WebviewWindow) -> Result<(), String> {
    window
        .as_ref()
        .set_focus()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn hide_search_window(
    window: WebviewWindow,
    state: tauri::State<'_, SearchWindowState>,
    session: u32,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    // A delayed Escape, focus check or menu completion belongs to its own session.
    if state.request().dismiss(session) {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

// WebView2 can lose focus to a child control and then miss the next top-level deactivation.
#[cfg(windows)]
mod activation {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetForegroundWindow, GA_ROOTOWNER, WA_INACTIVE, WM_ACTIVATE, WM_NCDESTROY,
        WM_SHOWWINDOW, WM_TIMER,
    };

    thread_local! {
        static OWNER: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
    }

    pub(super) fn watch(window: &WebviewWindow, session: u32) -> Result<HWND, String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        pending_focus::stop(hwnd);
        // The same procedure and ID update the existing subclass on a shortcut reopen.
        if !unsafe { SetWindowSubclass(hwnd, Some(on_message), 1, session as usize) }.as_bool() {
            return Err("Failed to watch search window activation".into());
        }
        OWNER.replace(Some(window.app_handle().clone()));
        Ok(hwnd)
    }

    unsafe extern "system" fn on_message(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        session: usize,
    ) -> LRESULT {
        let deactivated = match message {
            WM_ACTIVATE if wparam.0 as u16 as u32 == WA_INACTIVE => true,
            WM_TIMER if wparam.0 == pending_focus::TIMER => pending_focus::tick(hwnd, || {
                if let Some(window) = OWNER
                    .with_borrow(Clone::clone)
                    .and_then(|app| app.get_webview_window(LABEL))
                {
                    if let Err(error) = focus_webview(&window) {
                        log::warn!("Failed to focus search WebView: {error}");
                    }
                }
            }),
            WM_SHOWWINDOW if wparam.0 == 0 => {
                pending_focus::stop(hwnd);
                false
            }
            WM_NCDESTROY => {
                pending_focus::stop(hwnd);
                OWNER.take();
                let _ = RemoveWindowSubclass(hwnd, Some(on_message), id);
                false
            }
            _ => false,
        };
        if deactivated {
            pending_focus::stop(hwnd);
            if let Some(app) = OWNER.with_borrow(Clone::clone) {
                let _ = app.emit_to(LABEL, DEACTIVATED, session);
            }
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }

    pub(super) fn check(window: &WebviewWindow, restore_input: bool) -> Result<bool, String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        if !window.is_visible().map_err(|error| error.to_string())? {
            return Ok(false);
        }
        let mut active = unsafe { GetForegroundWindow() };
        if active.is_invalid() {
            active = unsafe { GetActiveWindow() };
        }
        if active != hwnd {
            // Owned popups belong to search, but must retain their keyboard focus.
            return Ok(unsafe { GetAncestor(active, GA_ROOTOWNER) } == hwnd);
        }
        if restore_input && unsafe { GetForegroundWindow() } == hwnd {
            focus_webview(window)?;
        }
        Ok(true)
    }
}

#[cfg(windows)]
pub(crate) fn active(window: &WebviewWindow) -> bool {
    activation::check(window, false).unwrap_or(false)
}

#[tauri::command]
pub(crate) fn check_search_window_focus(
    window: WebviewWindow,
    state: tauri::State<'_, SearchWindowState>,
    session: Option<u32>,
    restore_input: bool,
) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    if session.is_some_and(|id| id != state.request().session) {
        return Ok(false);
    }
    #[cfg(windows)]
    return activation::check(&window, restore_input);
    #[cfg(not(windows))]
    {
        let _ = restore_input;
        window.is_focused().map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loading_or_reloading_a_search_page_never_grants_a_reveal() {
        let mut request = OpenRequest::default();
        assert_eq!(request.claim(), None);
        assert!(!request.consume(None)); // A cached page may call show without claiming.

        assert_eq!(request.toggle(false), ShortcutAction::Open);
        let session = request.claim().unwrap();
        assert_eq!(request.claim(), None);
        assert!(request.consume(Some(session)));
        assert!(!request.consume(Some(session)));
        assert_eq!(request.claim(), None);
    }

    #[test]
    fn direct_show_requires_a_fresh_shortcut_each_time() {
        let mut request = OpenRequest::default();
        request.toggle(false);
        assert!(request.consume(None));
        assert!(!request.consume(None));
    }

    #[test]
    fn second_shortcut_cancels_a_cold_open_before_or_after_claim() {
        for claimed in [false, true] {
            let mut request = OpenRequest::default();
            assert_eq!(request.toggle(false), ShortcutAction::Open);
            let first = request.session;
            if claimed {
                assert_eq!(request.claim(), Some(first));
            }
            assert_eq!(request.toggle(false), ShortcutAction::Close(first));
            assert_eq!(request.claim(), None);
            assert!(!request.consume(Some(first)));
            assert!(!request.consume(None));
        }
    }

    #[test]
    fn visible_search_closes_without_foreground_and_old_callbacks_cannot_affect_reopening() {
        let mut request = OpenRequest::default();
        assert_eq!(request.toggle(false), ShortcutAction::Open);
        let first = request.claim().unwrap();
        assert!(request.consume(Some(first)));
        assert_eq!(request.toggle(true), ShortcutAction::Close(first));
        assert_eq!(request.claim(), None);
        assert_eq!(request.toggle(false), ShortcutAction::Open);
        let next = request.claim().unwrap();
        assert_ne!(first, next);
        assert!(!request.consume(Some(first)));
        assert!(!request.dismiss(first));
        assert!(request.consume(Some(next)));
    }

    #[test]
    fn dismiss_before_the_page_is_ready_revokes_its_reveal() {
        let mut request = OpenRequest::default();
        request.toggle(false);
        let session = request.claim().unwrap();
        assert!(request.dismiss(session));
        assert!(!request.consume(Some(session)));
        assert_eq!(request.toggle(false), ShortcutAction::Open);
    }

    fn assert_placements(
        layout: &DisplayLayout,
        anchor: (i32, i32),
        compact: (u32, u32),
        expanded: (u32, u32),
    ) {
        assert_eq!(
            bounds(layout, Placement::Show),
            (compact.into(), Some(anchor.into()))
        );
        assert_eq!(bounds(layout, Placement::Expand), (expanded.into(), None));
        assert_eq!(bounds(layout, Placement::Collapse), (compact.into(), None));
    }

    #[test]
    fn only_show_positions_the_window_and_centers_the_expanded_frame() {
        let layout = DisplayLayout {
            monitor: None,
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            scale_milli: 1000,
        };
        assert_placements(&layout, (636, 228), (648, 60), (648, 584));
    }

    #[test]
    fn reopening_uses_the_scaled_work_area_including_negative_offsets() {
        let layout = DisplayLayout {
            monitor: None,
            x: -1920,
            y: -1040,
            width: 1920,
            height: 1040,
            scale_milli: 1250,
        };
        assert_placements(&layout, (-1365, -885), (810, 75), (810, 730));
    }

    #[test]
    fn small_work_area_limits_both_width_and_expansion_before_centering() {
        let layout = DisplayLayout {
            monitor: None,
            x: 48,
            y: 32,
            width: 800,
            height: 600,
            scale_milli: 1500,
        };
        assert_placements(&layout, (48, 32), (800, 90), (800, 600));
    }
}
