//! 等旧窗口释放 main 标签，再构建隐藏的 WebView。整个操作在工作线程串行执行。

use std::sync::{atomic::Ordering, mpsc};
use std::time::Duration;

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow, WindowEvent};

fn close_previous(window: WebviewWindow) -> Result<Option<PhysicalPosition<i32>>, String> {
    // 最小化窗口的位置是任务栏坐标，重建时让启动台按当前工作区定位。
    let position = (!window.is_minimized().unwrap_or(true))
        .then(|| window.outer_position().ok())
        .flatten();
    let (send, receive) = mpsc::sync_channel(1);
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = send.try_send(());
        }
    });
    let was_visible = window.is_visible().map_err(|e| e.to_string())?;
    window
        .hide()
        .map_err(|e| format!("Failed to hide the previous window: {e}"))?;
    if let Err(error) = window.destroy() {
        if was_visible {
            window.show().map_err(|restore| format!("Failed to close the previous window: {error}; failed to show it again: {restore}"))?;
        }
        return Err(format!("Failed to close the previous window: {error}"));
    }
    if let Err(error) = receive.recv_timeout(Duration::from_secs(10)) {
        if window.app_handle().get_webview_window("main").is_some() {
            if was_visible {
                window.show().map_err(|restore| {
                    format!("Window close timed out: {error}; failed to show it again: {restore}")
                })?;
            }
            return Err(format!(
                "Failed to confirm the previous window closed: {error}"
            ));
        }
    }
    Ok(position)
}

fn replacement_page(tile: bool, positioned: bool, open_quick_import: bool) -> String {
    let target = if tile { "tile" } else { "regular" };
    let placement = if positioned { "positioned" } else { "centered" };
    let mut page = format!("index.html?replacementMode={target}&replacementPlacement={placement}");
    if open_quick_import {
        page.push_str("&quickImport=1");
    }
    page
}

pub(super) fn replace(
    app: &AppHandle,
    enabled: bool,
    open_quick_import: bool,
) -> Result<bool, String> {
    // 只有进入磁贴依赖 Explorer。宿主失效时依然允许退出。
    if enabled {
        super::host::find()?;
    }
    let position = app
        .get_webview_window("main")
        .map(close_previous)
        .transpose()?
        .flatten();
    let state = app.state::<crate::MainWindowState>();
    state.pending_show.store(true, Ordering::SeqCst);
    let page = replacement_page(enabled, position.is_some(), open_quick_import);
    let window = match crate::window::build_main_window(app, &page) {
        Ok(window) => window,
        Err(error) => {
            log::error!("Failed to create replacement window: {error}");
            crate::window::open_main_window(
                app,
                &replacement_page(enabled, false, open_quick_import),
            )
            .map_err(|restore| {
                format!("{error}; failed to restore the previous window mode: {restore}")
            })?;
            return Err(error);
        }
    };
    let (send, receive) = mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        if let Some(position) = position {
            if let Err(error) = window.set_position(position) {
                log::warn!("Could not retain launchpad position: {error}");
            }
        }
        crate::window::initialize_main_window(&window);
        let result = super::transition::configure_replacement(
            enabled,
            |mode| super::native::set_enabled(&window, mode),
            |mode| super::persist_enabled(window.app_handle(), mode),
            |mode| super::publish(&window, mode),
        );
        let _ = send.send(result);
    })
    .map_err(|e| e.to_string())?;
    receive.recv().map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::replacement_page;

    #[test]
    fn only_requested_replacements_start_quick_import() {
        assert_eq!(
            replacement_page(true, true, true),
            "index.html?replacementMode=tile&replacementPlacement=positioned&quickImport=1"
        );
        assert_eq!(
            replacement_page(false, false, false),
            "index.html?replacementMode=regular&replacementPlacement=centered"
        );
    }
}
