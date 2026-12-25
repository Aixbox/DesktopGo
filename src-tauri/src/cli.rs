#[cfg(windows)]
mod catalog;
#[cfg(windows)]
mod identity;
#[cfg(windows)]
mod install;
#[cfg(windows)]
mod pipe;

use crate::layout_bridge::Reply;
#[cfg(windows)]
use tauri::Manager;

#[derive(Default)]
pub struct CliListener {
    #[cfg(windows)]
    running: std::sync::atomic::AtomicBool,
}

#[cfg(windows)]
pub fn start(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if !install::executable(&app.package_info().name).is_ok_and(|path| path.is_file())
        || app
            .state::<CliListener>()
            .running
            .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = pipe::serve(&app).await {
            log::warn!("CLI listener stopped: {error}");
            app.state::<CliListener>()
                .running
                .store(false, Ordering::Release);
        }
    });
}

#[tauri::command]
pub async fn cli_status(window: tauri::Window, install: bool) -> Reply {
    // 安装按钮位于设置窗口及主窗口的启动引导中。
    if !matches!(window.label(), "main" | "settings") {
        return Err("Open Settings to install the CLI".into());
    }
    #[cfg(windows)]
    {
        let product = window.app_handle().package_info().name.clone();
        let status =
            tauri::async_runtime::spawn_blocking(move || install::status(&product, install))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?;
        start(window.app_handle());
        Ok(serde_json::json!(status))
    }
    #[cfg(not(windows))]
    {
        let _ = install;
        Err("Windows only".into())
    }
}
