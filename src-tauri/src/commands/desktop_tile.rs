use tauri::Manager;

use crate::MainWindowState;

fn main_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())
}

#[tauri::command]
pub fn get_desktop_tile_enabled(state: tauri::State<'_, MainWindowState>) -> bool {
    crate::window_style::main_window_desktop_tile_enabled(&state)
}

#[tauri::command]
pub async fn set_desktop_tile_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    crate::desktop_tile::set_enabled(app_handle, enabled).await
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
