#[cfg(windows)]
mod install;
#[cfg(windows)]
mod pipe;

use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tokio::sync::oneshot;

type Reply = Result<Value, String>;

#[derive(Default)]
pub struct LayoutBridge {
    requests: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    #[cfg(windows)]
    running: std::sync::atomic::AtomicBool,
}

#[cfg(windows)]
pub fn start(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if !install::executable().is_ok_and(|path| path.is_file())
        || app
            .state::<LayoutBridge>()
            .running
            .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = pipe::serve(&app).await {
            log::warn!("CLI listener stopped: {error}");
            app.state::<LayoutBridge>()
                .running
                .store(false, Ordering::Release);
        }
    });
}

#[tauri::command]
pub async fn cli_status(window: tauri::Window, install: bool) -> Reply {
    if window.label() != "settings" {
        return Err("Open Settings to install the CLI".into());
    }
    #[cfg(windows)]
    {
        let status = tauri::async_runtime::spawn_blocking(move || install::status(install))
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

async fn dispatch(app: &tauri::AppHandle, action: &str, input: Value) -> Reply {
    let window = app
        .get_webview_window("main")
        .ok_or("Open DesktopGo first")?;
    #[cfg(windows)]
    let resumed = crate::window::resources::resume(&window);
    let bridge = app.state::<LayoutBridge>();
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = oneshot::channel();
    bridge.requests.lock().unwrap().insert(id.clone(), sender);
    let event = serde_json::json!({"id": id, "action": action, "input": input});
    let result = match window.emit_to("main", "desktopgo:layout-request", event) {
        Ok(()) => tokio::time::timeout(std::time::Duration::from_secs(90), receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(|| {
                Err("Layout request timed out. Check layout before retrying.".into())
            }),
        Err(error) => Err(error.to_string()),
    };
    bridge.requests.lock().unwrap().remove(&id);
    #[cfg(windows)]
    if resumed && !window.is_visible().unwrap_or(true) {
        crate::window::resources::hide(&window);
    }
    result
}

#[tauri::command]
pub async fn ai_layout_request(window: tauri::Window, action: String, input: Value) -> Reply {
    if window.label() != "ai"
        || !matches!(
            action.as_str(),
            "snapshot" | "showPreview" | "clearPreview" | "commit"
        )
    {
        return Err("Unsupported layout request".into());
    }
    dispatch(window.app_handle(), &action, input).await
}

#[tauri::command]
pub fn complete_layout_request(
    window: tauri::Window,
    bridge: tauri::State<'_, LayoutBridge>,
    id: String,
    output: Option<Value>,
    error: Option<String>,
) {
    if window.label() == "main" {
        if let Some(sender) = bridge.requests.lock().unwrap().remove(&id) {
            let result = error.map_or_else(|| Ok(output.unwrap_or_default()), Err);
            let _ = sender.send(result);
        }
    }
}
