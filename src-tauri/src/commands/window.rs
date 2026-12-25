use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::launchpad_shortcut::{self, LaunchpadShortcutState, Target};
use crate::MainWindowState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct WindowFrameInsets {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

fn build_window_bounds(x: i32, y: i32, width: u32, height: u32) -> WindowBounds {
    WindowBounds {
        x,
        y,
        width,
        height,
    }
}

fn build_window_frame_insets(
    outer_position: tauri::PhysicalPosition<i32>,
    inner_position: tauri::PhysicalPosition<i32>,
    outer_size: tauri::PhysicalSize<u32>,
    inner_size: tauri::PhysicalSize<u32>,
) -> WindowFrameInsets {
    let left = inner_position.x - outer_position.x;
    let top = inner_position.y - outer_position.y;
    let right =
        (outer_position.x + outer_size.width as i32) - (inner_position.x + inner_size.width as i32);
    let bottom = (outer_position.y + outer_size.height as i32)
        - (inner_position.y + inner_size.height as i32);

    WindowFrameInsets {
        left,
        top,
        right,
        bottom,
    }
}

fn resolve_window_frame_insets(window: &tauri::WebviewWindow) -> WindowFrameInsets {
    let outer_position = window.outer_position().ok();
    let inner_position = window.inner_position().ok();
    let outer_size = window.outer_size().ok();
    let inner_size = window.inner_size().ok();

    match (outer_position, inner_position, outer_size, inner_size) {
        (Some(outer_position), Some(inner_position), Some(outer_size), Some(inner_size)) => {
            build_window_frame_insets(outer_position, inner_position, outer_size, inner_size)
        }
        _ => WindowFrameInsets::default(),
    }
}

fn resolve_window_work_area_bounds(window: &tauri::WebviewWindow) -> Option<WindowBounds> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let work_area = monitor.work_area();
    let insets = resolve_window_frame_insets(window);

    Some(build_window_bounds(
        work_area.position.x - insets.left,
        work_area.position.y - insets.top,
        work_area.size.width,
        work_area.size.height,
    ))
}

#[tauri::command]
pub fn toggle_window(window: tauri::Window) {
    let app_handle = window.app_handle();
    if crate::window_style::main_window_desktop_tile_enabled(
        app_handle.state::<MainWindowState>().inner(),
    ) {
        return;
    }
    crate::hide_main_window(app_handle);
}

#[tauri::command]
pub fn activate_main_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    crate::request_main_window_show(&app_handle);
    Ok(())
}

/// 把指定窗口带到前台并交出焦点。
///
/// 前端不要直接调用 `setFocus()`：它走 tao 的 `set_focus`，前台切换失败时会向当前前台程序
/// 注入 ALT 按键，让其他应用的窗口卡死在“ALT 按住”状态。
#[tauri::command]
pub fn activate_window(app_handle: tauri::AppHandle, label: String) -> Result<(), String> {
    let window = app_handle
        .get_webview_window(&label)
        .ok_or_else(|| format!("Window `{label}` not found"))?;
    crate::window::activate_webview_window(&window)
}

#[tauri::command]
pub fn apply_window_style(
    app_handle: tauri::AppHandle,
    style: String,
    theme_mode: Option<String>,
) -> Result<(), String> {
    if crate::main_window_should_recreate_for_surface_mode(&app_handle, Some(style.as_str()), None)
    {
        if let Some(window) = app_handle.get_webview_window("main") {
            window
                .destroy()
                .map_err(|error| format!("Failed to recreate main window: {error}"))?;
        }
        return Ok(());
    }

    crate::apply_main_window_style(&app_handle, Some(style.as_str()), theme_mode.as_deref())
}

#[tauri::command]
pub fn get_launchpad_shortcut_status(
    state: tauri::State<'_, LaunchpadShortcutState>,
) -> launchpad_shortcut::ShortcutStatus {
    state.status(Target::Launchpad)
}

#[tauri::command]
pub fn get_search_shortcut_status(
    state: tauri::State<'_, LaunchpadShortcutState>,
) -> launchpad_shortcut::ShortcutStatus {
    state.status(Target::Search)
}

#[tauri::command]
pub fn take_launchpad_shortcut_notice(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, LaunchpadShortcutState>,
) -> Option<launchpad_shortcut::ShortcutStatus> {
    // 隐藏预热、设置窗口以及重建后的主窗口都不能提前或重复消费提醒。
    let visible = window.label() == "main"
        && window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false);
    state.take_notice(visible)
}

#[tauri::command]
pub fn update_launchpad_shortcut(
    app_handle: tauri::AppHandle,
    shortcut_state: tauri::State<'_, LaunchpadShortcutState>,
    shortcut: String,
) -> Result<String, String> {
    launchpad_shortcut::update_registration(
        &app_handle,
        shortcut_state.inner(),
        Target::Launchpad,
        &shortcut,
    )
}

#[tauri::command]
pub fn update_search_shortcut(
    app_handle: tauri::AppHandle,
    shortcut_state: tauri::State<'_, LaunchpadShortcutState>,
    shortcut: String,
) -> Result<String, String> {
    launchpad_shortcut::update_registration(
        &app_handle,
        shortcut_state.inner(),
        Target::Search,
        &shortcut,
    )
}

// Mirrors startup.rs: only Windows has a registry backend; debug builds reject writes.
#[tauri::command]
pub fn get_launch_on_startup_access() -> Option<&'static str> {
    match (cfg!(windows), cfg!(debug_assertions)) {
        (true, false) => Some("read-write"),
        (true, true) => Some("read-only"),
        (false, _) => None,
    }
}

#[tauri::command]
pub fn get_launch_on_startup_enabled(app_handle: tauri::AppHandle) -> Result<bool, String> {
    crate::read_launch_on_startup_enabled(&app_handle)
}

#[tauri::command]
pub fn update_launch_on_startup_enabled(
    app_handle: tauri::AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    crate::set_launch_on_startup_enabled(&app_handle, enabled)
}

#[tauri::command]
pub async fn create_ai_window(app_handle: tauri::AppHandle, title: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::window::create_ai_window(&app_handle, &title)
    })
    .await
    .map_err(|error| format!("Failed to create AI window: {error}"))?
}

/// 创建设置窗口。必须保持 async：它跑在工作线程上，`build()` 只是把建窗排队给主线程；
/// 改成同步命令会在主线程内联建窗并嵌套消息泵，主窗口可见时直接死锁。
#[tauri::command]
pub async fn create_settings_window(
    app_handle: tauri::AppHandle,
    return_to_main: bool,
    tab: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::window::create_settings_window(&app_handle, return_to_main, tab.as_deref())
    })
    .await
    .map_err(|error| format!("Failed to create settings window: {error}"))?
}

/// 显示已由 `create_settings_window` 创建好的设置窗口。
#[tauri::command]
pub fn activate_settings_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    crate::show_settings_window(&app_handle)
}

/// 打开壁纸独立查看窗口（样式与设置窗口一致）。窗口已存在时直接返回 Ok，
/// 由前端通过全局事件换图并聚焦，不重复建窗。
#[tauri::command]
pub async fn open_wallpaper_viewer(
    app_handle: tauri::AppHandle,
    src: String,
    title: String,
    subtitle: String,
) -> Result<(), String> {
    if app_handle.get_webview_window("wallpaper-viewer").is_some() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        crate::window::create_wallpaper_viewer_window(&app_handle, &src, &title, &subtitle)
    })
    .await
    .map_err(|error| format!("Failed to create wallpaper viewer window: {error}"))?
}

#[tauri::command]
pub fn get_main_window_always_on_top_enabled(
    main_window_state: tauri::State<'_, MainWindowState>,
) -> Result<bool, String> {
    Ok(crate::main_window_manual_always_on_top_enabled(
        main_window_state.inner(),
    ))
}

#[tauri::command]
pub fn set_main_window_always_on_top_enabled(
    app_handle: tauri::AppHandle,
    main_window_state: tauri::State<'_, MainWindowState>,
    enabled: bool,
) -> Result<bool, String> {
    crate::set_main_window_manual_always_on_top_enabled(main_window_state.inner(), enabled);
    crate::apply_main_window_runtime_mode(&app_handle, main_window_state.inner());
    Ok(enabled)
}

#[tauri::command]
pub fn close_settings_window(
    app_handle: tauri::AppHandle,
    return_to_main: bool,
    reopen_onboarding: Option<bool>,
) -> Result<(), String> {
    if let Some(window) = app_handle.get_webview_window("settings") {
        window
            .destroy()
            .map_err(|error| format!("Failed to destroy settings window: {error}"))?;
    }

    if return_to_main {
        let app_handle = app_handle.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            // 调整窗口大小或关闭常驻后，主窗口可能需要重建。等它就绪并显示时再交付请求。
            if reopen_onboarding == Some(true) {
                app_handle
                    .state::<MainWindowState>()
                    .reopen_onboarding
                    .store(true, Ordering::SeqCst);
            }
            if app_handle.get_webview_window("main").is_some() {
                crate::show_main_window(&app_handle);
            } else {
                crate::request_main_window_show(&app_handle);
            }
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.emit(crate::SETTINGS_RETURNED_TO_MAIN_EVENT, ());
            }
        });
    }

    Ok(())
}

#[tauri::command]
pub fn get_window_persistent_enabled(state: tauri::State<'_, MainWindowState>) -> bool {
    crate::window_style::main_window_persistent_enabled(state.inner())
}

// Resolve the same policy that the next native drag will consume. Never
// interpret the drag handler's fail-closed default as an observed preference.
#[tauri::command]
pub fn get_drag_out_hide_policy(app: tauri::AppHandle) -> Option<bool> {
    #[cfg(windows)]
    {
        let store = crate::storage_profile::settings_store(&app).ok()?;
        let expected = store.get("hideOnIconDragOut")?.as_bool()?;
        let live = crate::imported_files::hide_on_icon_drag_out(&app);
        (expected == live && store.get("hideOnIconDragOut")?.as_bool()? == live).then_some(live)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

// Only report a mode when the real client size unambiguously matches it.
#[tauri::command]
pub fn get_live_window_mode(app: tauri::AppHandle) -> Option<&'static str> {
    let Some(window) = app.get_webview_window("main") else {
        return Some("closed");
    };
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    let bounds = resolve_window_work_area_bounds(&window)?;
    let mut matched =
        (size.width == bounds.width && size.height == bounds.height).then_some("fullscreen");
    for (mode, width, height) in [("medium", 1280., 720.), ("large", 1600., 900.)] {
        let (w, h) = crate::window_style::window_size_with_shadow(width, height);
        if tauri::LogicalSize::new(w, h).to_physical::<u32>(scale) == size {
            if matched.is_some() {
                return None;
            }
            matched = Some(mode);
        }
    }
    matched
}

#[tauri::command]
pub fn sync_window_persistent_state(
    app_handle: tauri::AppHandle,
    main_window_state: tauri::State<'_, MainWindowState>,
    enabled: bool,
) -> Result<bool, String> {
    crate::set_main_window_persistent_enabled(main_window_state.inner(), enabled);

    if crate::main_window_should_recreate_for_surface_mode(&app_handle, None, Some(enabled)) {
        if let Some(window) = app_handle.get_webview_window("main") {
            window
                .destroy()
                .map_err(|error| format!("Failed to recreate main window: {error}"))?;
        }
    }

    crate::apply_main_window_runtime_mode(&app_handle, main_window_state.inner());

    if enabled && app_handle.get_webview_window("main").is_some() {
        crate::apply_main_window_style(&app_handle, None, None)?;
    }

    if !enabled && !crate::window_style::main_window_desktop_tile_enabled(main_window_state.inner())
    {
        if let Some(window) = app_handle.get_webview_window("main") {
            window
                .destroy()
                .map_err(|error| format!("Failed to destroy main window: {error}"))?;
        }
    }

    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.emit(
            crate::WINDOW_PERSISTENT_CHANGED_EVENT,
            crate::WindowPersistentChangedPayload { enabled },
        );
    }

    Ok(enabled)
}

#[tauri::command]
pub fn set_window_mode(
    app_handle: tauri::AppHandle,
    mode: String,
    width: Option<u32>,
    height: Option<u32>,
    preserve_position: Option<bool>,
) {
    if let Some(window) = app_handle.get_webview_window("main") {
        if mode == "fullscreen" {
            let _ = window.set_fullscreen(false);
            let _ = window.unmaximize();

            if let Some(bounds) = resolve_window_work_area_bounds(&window) {
                let _ = crate::desktop_tile::set_position(&window, bounds.x, bounds.y);
                let _ = window.set_size(tauri::PhysicalSize::new(bounds.width, bounds.height));
            }
        } else {
            let _ = window.set_fullscreen(false);
            let _ = window.unmaximize();
            if let (Some(width), Some(height)) = (width, height) {
                let (width, height) =
                    crate::window_style::window_size_with_shadow(width as f64, height as f64);
                let _ = window.set_size(tauri::LogicalSize::new(width, height));
                if preserve_position == Some(true) {
                    return;
                }
                if crate::window_style::main_window_desktop_tile_enabled(
                    &app_handle.state::<MainWindowState>(),
                ) {
                    let _ = crate::desktop_tile::center(&window);
                } else {
                    let _ = window.center();
                }
            }
        }
    }
}

#[tauri::command]
pub fn notify_main_window_ready(
    app_handle: tauri::AppHandle,
    main_window_state: tauri::State<'_, MainWindowState>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    // 旧 WebView 的最后一个 IPC 可能在同名的新窗口创建后才到达。
    #[cfg(windows)]
    if window.hwnd().ok().is_none_or(|hwnd| {
        app_handle
            .get_webview_window("main")
            .and_then(|main| main.hwnd().ok())
            != Some(hwnd)
    }) {
        return Ok(());
    }
    if window.label() != "main" {
        return Ok(());
    }
    if !main_window_state.ready.swap(true, Ordering::SeqCst) {
        log::info!("Launchpad frontend ready");
    }

    // 主窗口就绪即调度一次启动更新检查（内部自带防重入与延迟）。
    crate::updater::schedule_startup_update_check(app_handle.clone());

    let handle = app_handle.clone();
    app_handle
        .run_on_main_thread(move || crate::window::flush_main_window_show(&handle))
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_window_bounds_preserves_monitor_origin_and_size() {
        assert_eq!(
            build_window_bounds(-1920, 0, 1920, 1080),
            WindowBounds {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1080,
            }
        );
    }

    #[test]
    fn build_window_bounds_supports_non_primary_monitor_offsets() {
        assert_eq!(
            build_window_bounds(2560, -180, 2560, 1440),
            WindowBounds {
                x: 2560,
                y: -180,
                width: 2560,
                height: 1440,
            }
        );
    }

    #[test]
    fn build_window_frame_insets_extracts_hidden_shadow_offsets() {
        assert_eq!(
            build_window_frame_insets(
                tauri::PhysicalPosition::new(-8, 0),
                tauri::PhysicalPosition::new(0, 0),
                tauri::PhysicalSize::new(1936, 1048),
                tauri::PhysicalSize::new(1920, 1040),
            ),
            WindowFrameInsets {
                left: 8,
                top: 0,
                right: 8,
                bottom: 8,
            }
        );
    }
}
