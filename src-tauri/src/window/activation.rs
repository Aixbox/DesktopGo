//! Coalesce the initial WebView build and retain the first activation until it is usable.

use std::sync::atomic::Ordering;
use std::time::Instant;

use tauri::{AppHandle, Manager};

use crate::MainWindowState;

#[derive(Debug, PartialEq)]
enum ShortcutAction {
    Show,
    Minimize,
    Hide,
}

fn shortcut_action(
    state: &MainWindowState,
    visible: bool,
    minimized: bool,
    foreground: bool,
) -> ShortcutAction {
    if !visible
        || minimized
        || !foreground
        || !ready_to_show(state)
        || super::main_window_desktop_tile_enabled(state)
    {
        ShortcutAction::Show
    } else if super::main_window_persistent_enabled(state) {
        ShortcutAction::Minimize
    } else {
        ShortcutAction::Hide
    }
}

// Only a completed global shortcut toggles. A quick third press must not be
// coalesced by the debounce for ordinary requests to show the launchpad.
pub(crate) fn toggle_launchpad_shortcut(app: &AppHandle) {
    #[cfg(windows)]
    if crate::windows_drag_out::is_active() || crate::shell_context_menu::main_menu_active() {
        return;
    }
    let state = app.state::<MainWindowState>();
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        if matches!(window.is_enabled(), Ok(false)) {
            return;
        }
        let action = shortcut_action(
            &state,
            window.is_visible().unwrap_or(false),
            window.is_minimized().unwrap_or(true),
            super::main_window_is_foreground(&window),
        );
        if action != ShortcutAction::Show {
            state.pending_show.store(false, Ordering::SeqCst);
            if action == ShortcutAction::Minimize {
                super::clear_main_window_blur_guard(&state);
                if let Err(error) = window.minimize() {
                    log::warn!("Failed to minimize launchpad: {error}");
                }
            } else {
                super::hide_main_window(app);
            }
            return;
        }
    }
    queue_main_window_show(app);
}

pub(crate) fn request_main_window_show(app: &AppHandle) {
    let state = app.state::<MainWindowState>();
    if let Ok(mut last) = state.last_show_request.lock() {
        let now = Instant::now();
        if last.is_some_and(|previous| now.duration_since(previous).as_millis() < 300) {
            return;
        }
        *last = Some(now);
    }
    queue_main_window_show(app);
}

fn queue_main_window_show(app: &AppHandle) {
    app.state::<MainWindowState>()
        .pending_show
        .store(true, Ordering::SeqCst);
    warm_main_window(app);
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || flush_main_window_show(&handle)) {
        log::warn!("Failed to queue launchpad activation: {error}");
    }
}

pub(crate) fn warm_main_window(app: &AppHandle) {
    let state = app.state::<MainWindowState>();
    if state.desktop_tile_transitioning.load(Ordering::SeqCst)
        || app.get_webview_window("main").is_some()
        || state.warming.swap(true, Ordering::SeqCst)
    {
        return;
    }
    let handle = app.clone();
    // Tauri's worker-thread builder queues native WebView creation to its event loop.
    // This avoids starting it inside setup or a hotkey or single-instance callback.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = build_and_initialize(&handle) {
            handle
                .state::<MainWindowState>()
                .warming
                .store(false, Ordering::SeqCst);
            log::error!("Failed to warm launchpad: {error}");
        }
    });
}

fn build_and_initialize(app: &AppHandle) -> Result<(), String> {
    // Serialize the initial build with a Desktop Tile rebuild from Settings.
    let state = app.state::<MainWindowState>();
    let request = state.desktop_tile_requests.clone().blocking_lock_owned();
    let handle = app.clone();
    let window = if app.get_webview_window("main").is_none() {
        Some(super::build_main_window(app, "index.html")?)
    } else {
        None
    };
    app.run_on_main_thread(move || {
        let _request = request;
        if let Some(window) = window {
            super::initialize_main_window(&window);
            crate::desktop_tile::restore_at_startup(&window);
        }
        handle
            .state::<MainWindowState>()
            .warming
            .store(false, Ordering::SeqCst);
        flush_main_window_show(&handle);
        // Let the launchpad create the first native WebView, then load search while
        // the launchpad frontend initializes. An earlier shortcut can start it too.
        super::search::warm(&handle);
    })
    .map_err(|error| error.to_string())
}

pub(crate) fn flush_main_window_show(app: &AppHandle) {
    let state = app.state::<MainWindowState>();
    if take_ready_show(&state) {
        super::show_main_window(app);
    }
}

fn ready_to_show(state: &MainWindowState) -> bool {
    !state.warming.load(Ordering::SeqCst)
        && !state.desktop_tile_transitioning.load(Ordering::SeqCst)
        && state.ready.load(Ordering::SeqCst)
}

fn take_ready_show(state: &MainWindowState) -> bool {
    ready_to_show(state) && state.pending_show.swap(false, Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::window::{
        main_window_blur_guard_active, set_main_window_blur_guard, yield_launchpad_focus_to_search,
        MAIN_WINDOW_BLUR_GUARD_MS,
    };

    #[test]
    fn shortcut_restores_a_hidden_minimized_or_covered_launchpad_before_minimizing_again() {
        use ShortcutAction::*;
        let state = MainWindowState::default();
        state.ready.store(true, Ordering::SeqCst);
        state
            .window_persistent_enabled
            .store(true, Ordering::SeqCst);
        assert_eq!(shortcut_action(&state, false, false, false), Show);
        assert_eq!(shortcut_action(&state, true, false, true), Minimize);
        // Win32 can still report a minimized window as visible and even foreground.
        assert_eq!(shortcut_action(&state, true, true, true), Show);
        assert_eq!(shortcut_action(&state, true, false, false), Show);
        assert_eq!(shortcut_action(&state, true, false, true), Minimize);

        state
            .window_persistent_enabled
            .store(false, Ordering::SeqCst);
        assert_eq!(shortcut_action(&state, true, false, true), Hide);
        assert_eq!(shortcut_action(&state, false, false, false), Show);
    }

    #[test]
    fn shortcut_cannot_dismiss_a_starting_rebuilding_or_pinned_window() {
        let state = MainWindowState::default();
        let action = || shortcut_action(&state, true, false, true);
        assert_eq!(action(), ShortcutAction::Show);
        state.ready.store(true, Ordering::SeqCst);
        for flag in [
            &state.warming,
            &state.desktop_tile_transitioning,
            &state.desktop_tile_enabled,
        ] {
            flag.store(true, Ordering::SeqCst);
            assert_eq!(action(), ShortcutAction::Show);
            flag.store(false, Ordering::SeqCst);
        }
    }

    #[test]
    fn search_supersedes_startup_and_queued_focus_retries_but_keeps_desktop_tiles() {
        let state = MainWindowState::default();
        state.pending_show.store(true, Ordering::SeqCst);
        yield_launchpad_focus_to_search(&state);
        assert!(!state.pending_show.load(Ordering::SeqCst));

        state.ready.store(true, Ordering::SeqCst);
        set_main_window_blur_guard(&state, MAIN_WINDOW_BLUR_GUARD_MS);
        yield_launchpad_focus_to_search(&state);
        assert!(!main_window_blur_guard_active(&state));
        assert!(!state.suppress_blur.load(Ordering::SeqCst));

        state.desktop_tile_enabled.store(true, Ordering::SeqCst);
        state.pending_show.store(true, Ordering::SeqCst);
        state.ready.store(false, Ordering::SeqCst);
        yield_launchpad_focus_to_search(&state);
        assert!(state.pending_show.load(Ordering::SeqCst));
    }

    #[test]
    fn first_show_survives_native_and_frontend_warmup() {
        let state = MainWindowState::default();
        state.pending_show.store(true, Ordering::SeqCst);
        state.warming.store(true, Ordering::SeqCst);
        assert!(!take_ready_show(&state));
        state.ready.store(true, Ordering::SeqCst);
        assert!(!take_ready_show(&state));
        state.warming.store(false, Ordering::SeqCst);
        assert!(take_ready_show(&state));
        assert!(!take_ready_show(&state));
    }

    #[test]
    fn hidden_ready_window_does_not_show_without_a_request() {
        let state = MainWindowState::default();
        state.ready.store(true, Ordering::SeqCst);
        assert!(!take_ready_show(&state));
    }
}
