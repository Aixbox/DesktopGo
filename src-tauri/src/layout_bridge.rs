use serde_json::Value;
use std::collections::HashMap;
use std::sync::{atomic::Ordering, Mutex};
use tauri::{Emitter, Manager};
use tokio::sync::oneshot;

pub(crate) type Reply = Result<Value, String>;

#[derive(Default)]
pub struct LayoutBridge {
    requests: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
}

pub(crate) async fn dispatch(app: &tauri::AppHandle, action: &str, input: Value) -> Reply {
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
            "snapshot" | "showPreview" | "previewStatus" | "clearPreview" | "commit"
        )
    {
        return Err("Unsupported layout request".into());
    }
    let app = window.app_handle();
    if action == "showPreview" {
        // A replacement WebView has the same label before it has a layout listener.
        // Keep this one request on the same window until it acknowledges the draft.
        let state = app.state::<crate::MainWindowState>();
        let Ok(_guard) = state.desktop_tile_requests.try_lock() else {
            return Ok(serde_json::json!({ "busy": true }));
        };
        if !state.ready.load(Ordering::SeqCst) {
            return Ok(serde_json::json!({ "busy": true }));
        }
        return dispatch(app, &action, input).await;
    }
    dispatch(app, &action, input).await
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
