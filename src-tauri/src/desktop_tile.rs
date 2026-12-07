//! 桌面磁贴的生命周期和设置。窗口操作始终在 Tauri 主线程执行。

use std::sync::atomic::Ordering;

use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_store::StoreExt;

#[cfg(windows)]
mod host;
#[cfg(windows)]
mod native;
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
        if state.ready.load(Ordering::SeqCst) {
            // 原生重挂载已经保留了可见窗口的画面。再次调用 show 会让透明 WebView2
            // 重新提交一帧，切换时会出现短暂的黑闪。
            if !window.is_visible().unwrap_or(false) {
                crate::show_main_window(app);
            }
        } else {
            state.pending_show.store(true, Ordering::SeqCst);
        }
    }
}

fn change_window_mode(
    window: &WebviewWindow,
    enabled: bool,
    restoring: bool,
) -> Result<bool, String> {
    let app = window.app_handle();
    let state = app.state::<crate::MainWindowState>();
    let previous = state.desktop_tile_enabled.load(Ordering::SeqCst);
    // Win32 can deliver focus messages during SetParent. Delay blur handling through the change.
    state
        .desktop_tile_transitioning
        .store(true, Ordering::SeqCst);
    let result = transition::change(
        previous,
        enabled,
        |mode| apply(window, mode),
        |mode| {
            if restoring {
                Ok(())
            } else {
                persist_enabled(app, mode)
            }
        },
        |mode| publish(window, mode),
    );
    state
        .desktop_tile_transitioning
        .store(false, Ordering::SeqCst);
    result
}

pub(crate) async fn set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    let state = app.state::<crate::MainWindowState>();
    let _request = state.desktop_tile_requests.lock().await;
    if enabled && app.get_webview_window("main").is_none() {
        // WebView2 initialization can deadlock when invoked inline from another window's IPC.
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if app.get_webview_window("main").is_none() {
                crate::window::create_main_window(&app);
            }
        })
        .await
        .map_err(|error| format!("Failed to create the desktop tile window: {error}"))?;
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = match handle.get_webview_window("main") {
            Some(window) => change_window_mode(&window, enabled, false),
            None if !enabled => persist_enabled(&handle, false).map(|()| false),
            None => Err("Main window not found".into()),
        };
        let _ = send.send(result);
    })
    .map_err(|error| format!("Failed to dispatch desktop tile change: {error}"))?;
    receive.await.map_err(|error| error.to_string())?
}

pub(crate) fn install(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed)
            && app
                .state::<crate::MainWindowState>()
                .desktop_tile_enabled
                .swap(false, Ordering::SeqCst)
        {
            let _ = app.emit(CHANGED_EVENT, false);
        }
    });

    if !read_saved_enabled(window.app_handle()) {
        return;
    }
    let main_window = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        if let Err(error) = change_window_mode(&main_window, true, true) {
            log::warn!("Failed to restore saved desktop tile: {error}");
            if let Err(error) = persist_enabled(main_window.app_handle(), false) {
                log::warn!("Failed to clear saved desktop tile mode: {error}");
            }
        }
    }) {
        log::warn!("Failed to dispatch desktop tile restore: {error}");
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
