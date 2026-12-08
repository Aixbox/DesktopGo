//! 桌面磁贴的生命周期和设置。窗口操作始终在 Tauri 主线程执行。

use std::sync::atomic::Ordering;

use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_store::StoreExt;

#[cfg(windows)]
mod host;
#[cfg(windows)]
mod native;
#[cfg(windows)]
mod replacement;
mod transition;

const SETTING_KEY: &str = "desktopTileEnabled";
const CHANGED_EVENT: &str = "desktopgo://desktop-tile-changed";

fn read_saved_enabled(app: &tauri::AppHandle) -> bool {
    app.store(crate::storage_profile::settings_store_path())
        .ok()
        .and_then(|store| store.get(SETTING_KEY))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

fn persist_enabled(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let store = app
        .store(crate::storage_profile::settings_store_path())
        .map_err(|error| format!("Failed to open desktop tile setting: {error}"))?;
    let previous = store.get(SETTING_KEY);
    store.set(SETTING_KEY, enabled);
    if let Err(error) = store.save() {
        // 插件会自动保存内存中的值，失败后也需要恢复缓存。
        if let Some(previous) = previous {
            store.set(SETTING_KEY, previous);
        } else {
            store.delete(SETTING_KEY);
        }
        return Err(format!("Failed to save desktop tile setting: {error}"));
    }
    Ok(())
}

fn apply(window: &WebviewWindow, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    return native::set_enabled(window, enabled);
    #[cfg(not(windows))]
    {
        let _ = window;
        if enabled {
            Err("Desktop tile mode is only supported on Windows".into())
        } else {
            Ok(())
        }
    }
}

fn publish(window: &WebviewWindow, enabled: bool) {
    let app = window.app_handle();
    let state = app.state::<crate::MainWindowState>();
    state.desktop_tile_enabled.store(enabled, Ordering::SeqCst);
    crate::apply_main_window_runtime_mode(app, &state);
    if let Err(error) = app.emit(CHANGED_EVENT, enabled) {
        log::warn!("Failed to broadcast desktop tile state: {error}");
    }
    if enabled {
        state.pending_show.store(true, Ordering::SeqCst);
    }
}

pub(crate) async fn set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    let state = app.state::<crate::MainWindowState>();
    let _request = state.desktop_tile_requests.lock().await;
    if enabled == state.desktop_tile_enabled.load(Ordering::SeqCst) {
        if !enabled && app.get_webview_window("main").is_none() {
            persist_enabled(&app, false)?;
        }
        return Ok(enabled);
    }
    state
        .desktop_tile_transitioning
        .store(true, Ordering::SeqCst);
    let result = set_window_mode(&app, enabled).await;
    state
        .desktop_tile_transitioning
        .store(false, Ordering::SeqCst);
    if state.ready.load(Ordering::SeqCst) && state.pending_show.swap(false, Ordering::SeqCst) {
        let handle = app.clone();
        app.run_on_main_thread(move || crate::show_main_window(&handle))
            .map_err(|e| e.to_string())?;
    }
    result
}

async fn set_window_mode(app: &tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || replacement::replace(&handle, enabled))
            .await
            .map_err(|e| format!("Failed to replace main window: {e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, enabled);
        Err("Desktop tile mode is only supported on Windows".into())
    }
}

pub(crate) fn install(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let state = app.state::<crate::MainWindowState>();
            if state.desktop_tile_enabled.swap(false, Ordering::SeqCst)
                && !state.desktop_tile_transitioning.load(Ordering::SeqCst)
            {
                let _ = app.emit(CHANGED_EVENT, false);
            }
        }
    });
}

pub(crate) fn restore_saved(window: &WebviewWindow) {
    if !read_saved_enabled(window.app_handle()) {
        return;
    }
    if let Err(error) = apply(window, true) {
        log::warn!("Failed to restore saved desktop tile: {error}");
        if let Err(error) = persist_enabled(window.app_handle(), false) {
            log::warn!("Failed to clear saved desktop tile mode: {error}");
        }
        publish(window, false);
    } else {
        publish(window, true);
    }
}

pub(crate) fn center(window: &WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    return native::center(window);
    #[cfg(not(windows))]
    window.center().map_err(|error| error.to_string())
}

pub(crate) fn set_position(window: &WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    #[cfg(windows)]
    if crate::window_style::main_window_desktop_tile_enabled(
        &window.app_handle().state::<crate::MainWindowState>(),
    ) {
        return native::set_position(window, x, y);
    }
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|error| error.to_string())
}

pub(crate) fn start_dragging(window: &WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    if crate::window_style::main_window_desktop_tile_enabled(
        &window.app_handle().state::<crate::MainWindowState>(),
    ) {
        return native::start_dragging(window);
    }
    window.start_dragging().map_err(|error| error.to_string())
}
