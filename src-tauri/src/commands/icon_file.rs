use crate::icons::ImportDroppedPathsResult;
#[cfg(windows)]
use crate::{icons, windows_file_clipboard};

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum IconFileAction {
    Copy,
    Reveal,
}

#[tauri::command]
pub(crate) async fn icon_file_action(
    window: tauri::WebviewWindow,
    id: String,
    action: IconFileAction,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let path = icons::icon_file_path(window.app_handle(), &id)?;
            match action {
                IconFileAction::Copy => {
                    let owner = window.hwnd().map_err(|e| e.to_string())?;
                    windows_file_clipboard::copy_files(owner, &[&path])
                }
                IconFileAction::Reveal => {
                    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
                }
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, id, action);
        Err("unavailable".into())
    }
}

#[tauri::command]
pub(crate) async fn paste_icon_files(
    window: tauri::WebviewWindow,
) -> Result<ImportDroppedPathsResult, String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            // Release the clipboard before probing paths or locking the library.
            let paths = windows_file_clipboard::read_files()?;
            icons::import_pasted_files(window.app_handle(), paths)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("unavailable".into())
    }
}
