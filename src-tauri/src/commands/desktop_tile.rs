use tauri::{ipc::Channel, Manager};

use crate::MainWindowState;

fn main_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())
}

// 命令在 UI 线程同步结束 IPC 请求。跨越窗口重建的结果由 Channel 按 WebView 实例投递，
// 不保留 Wry 自定义协议请求的 HWND，也不会把旧请求的结果发给同名的新 main。
type TileResult = Channel<Result<bool, String>>;

#[tauri::command]
pub fn get_desktop_tile_enabled(app_handle: tauri::AppHandle, on_result: TileResult) {
    tauri::async_runtime::spawn(async move {
        let state = app_handle.state::<MainWindowState>();
        // 新窗口只能读取挂载和保存完成后的模式。
        let _request = state.desktop_tile_requests.lock().await;
        let enabled = crate::window_style::main_window_desktop_tile_enabled(&state);
        let _ = on_result.send(Ok(enabled));
    });
}

#[tauri::command]
pub fn set_desktop_tile_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
    open_quick_import: Option<bool>,
    on_result: TileResult,
) {
    tauri::async_runtime::spawn(async move {
        let result = crate::desktop_tile::set_enabled(
            app_handle,
            enabled,
            open_quick_import.unwrap_or(false),
        )
        .await;
        if let Err(error) = &result {
            log::error!("Failed to set desktop tile mode to {enabled}: {error}");
        }
        let _ = on_result.send(result);
    });
}

#[tauri::command]
pub fn center_desktop_tile(app_handle: tauri::AppHandle) -> Result<(), String> {
    if !crate::window_style::main_window_desktop_tile_enabled(
        &app_handle.state::<MainWindowState>(),
    ) {
        return Err("Desktop tile mode is not enabled".into());
    }
    crate::desktop_tile::center(&main_window(&app_handle)?)
}

#[tauri::command]
pub fn set_main_window_position(
    app_handle: tauri::AppHandle,
    x: i32,
    y: i32,
) -> Result<(), String> {
    crate::desktop_tile::set_position(&main_window(&app_handle)?, x, y)
}

#[tauri::command]
pub fn start_main_window_drag(app_handle: tauri::AppHandle) -> Result<(), String> {
    crate::desktop_tile::start_dragging(&main_window(&app_handle)?)
}
