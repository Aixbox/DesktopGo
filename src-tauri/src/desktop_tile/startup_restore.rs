//! Explorer's icon host can appear after the launchpad WebView.

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{Manager, WebviewWindow};

const RETRY_INTERVAL: Duration = Duration::from_millis(250);
const MAX_PROBES: usize = 40;

pub(super) fn restore(window: &WebviewWindow) {
    if !super::read_saved_enabled(window.app_handle()) {
        return;
    }
    if super::host::find().is_ok() {
        super::restore_saved(window);
        return;
    }
    log::info!("Waiting for Explorer desktop host to restore Desktop Tile");
    let window = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for _ in 0..MAX_PROBES {
            std::thread::sleep(RETRY_INTERVAL);
            if super::host::find().is_ok() {
                let handle = window.app_handle().clone();
                if let Err(error) = handle.run_on_main_thread(move || restore_current(&window)) {
                    log::warn!("Could not queue Desktop Tile restore: {error}");
                }
                return;
            }
        }
        log::warn!("Explorer desktop host did not become ready for Desktop Tile");
    });
}

fn restore_current(window: &WebviewWindow) {
    let app = window.app_handle();
    let state = app.state::<crate::MainWindowState>();
    let Ok(_request) = state.desktop_tile_requests.try_lock() else {
        return;
    };
    if state.desktop_tile_enabled.load(Ordering::SeqCst)
        || window.hwnd().ok().is_none_or(|hwnd| {
            app.get_webview_window("main")
                .and_then(|main| main.hwnd().ok())
                != Some(hwnd)
        })
    {
        return;
    }
    super::restore_saved(window);
    crate::window::flush_main_window_show(app);
}
