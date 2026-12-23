//! A desktop tile is an Explorer child. IFileDialog promotes a child owner to
//! its root, which would leave Explorer disabled if DesktopGo exited mid-pick.

use serde::Deserialize;
use std::path::PathBuf;
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tokio::sync::oneshot;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetForegroundWindow, GetWindowThreadProcessId, GA_ROOT,
};

#[derive(Deserialize)]
struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PickerOptions {
    title: Option<String>,
    #[serde(default)]
    directory: bool,
    #[serde(default)]
    multiple: bool,
    #[serde(default)]
    filters: Vec<Filter>,
    default_path: Option<PathBuf>,
}

fn use_main_owner(hwnd: HWND) -> Result<bool, String> {
    let mut pid = 0;
    unsafe {
        let root = GetAncestor(hwnd, GA_ROOT);
        if !root.0.is_null() {
            GetWindowThreadProcessId(root, Some(&mut pid));
        }
    }
    owner_in_process(pid)
}

fn owner_in_process(root_pid: u32) -> Result<bool, String> {
    if root_pid == 0 {
        return Err("Cannot identify the main window root".into());
    }
    Ok(root_pid == std::process::id())
}

// Keep only our own tile inert. The exact WebView instance is restored on
// cancellation, errors and success, without activating a background desktop.
struct PausedTile(WebviewWindow);

impl Drop for PausedTile {
    fn drop(&mut self) {
        let window = &self.0;
        if let Err(error) = window.set_enabled(true) {
            log::warn!("Failed to restore desktop tile input: {error}");
            return;
        }
        if let Ok(hwnd) = window.hwnd() {
            let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
            if !root.0.is_null() && unsafe { GetForegroundWindow() } == root {
                let _ = window.as_ref().set_focus();
            }
        }
    }
}

fn picker(window: &WebviewWindow, options: PickerOptions) -> FileDialogBuilder<tauri::Wry> {
    let mut dialog = window.dialog().file();
    if let Some(title) = options.title {
        dialog = dialog.set_title(title);
    }
    for filter in options.filters {
        let extensions: Vec<_> = filter.extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(filter.name, &extensions);
    }
    // Match the plugin's defaultPath semantics for both folders and file names.
    if let Some(path) = options.default_path {
        let path: PathBuf = path.components().collect();
        if !path.is_dir() {
            if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
                if !parent.as_os_str().is_empty() {
                    dialog = dialog.set_directory(parent);
                }
                return dialog.set_file_name(name.to_string_lossy());
            }
        }
        dialog = dialog.set_directory(path);
    }
    dialog
}

#[tauri::command]
pub(crate) async fn pick_main_path(
    window: WebviewWindow,
    options: PickerOptions,
) -> Result<Option<FilePath>, String> {
    if window.label() != "main" || options.multiple {
        return Err("Unsupported path picker request".into());
    }
    // A second click must not queue another dialog. Mode switches use this
    // same gate, so the checked HWND cannot be reparented while Show runs.
    let state = window.state::<crate::MainWindowState>();
    let Ok(request) = state.desktop_tile_requests.clone().try_lock_owned() else {
        return Ok(None);
    };
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    if window
        .get_webview_window("main")
        .and_then(|main| main.hwnd().ok())
        != Some(hwnd)
        || !window.is_enabled().map_err(|error| error.to_string())?
    {
        return Ok(None);
    }
    let directory = options.directory;
    let mut dialog = picker(&window, options);
    let tile = if use_main_owner(hwnd)? {
        dialog = dialog.set_parent(&window);
        None
    } else {
        window
            .set_enabled(false)
            .map_err(|error| error.to_string())?;
        Some(PausedTile(window))
    };
    let (send, receive) = oneshot::channel();
    let finish = move |path: Option<FilePath>| {
        drop(tile);
        drop(request);
        let _ = send.send(path.map(FilePath::simplified));
    };
    if directory {
        dialog.pick_folder(finish);
    } else {
        dialog.pick_file(finish);
    }
    receive
        .await
        .map_err(|_| "Path picker closed unexpectedly".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_modal_owner_must_resolve_to_this_process() {
        let own = std::process::id();
        assert_eq!(owner_in_process(own), Ok(true));
        assert_eq!(owner_in_process(own + 1), Ok(false));
        assert!(owner_in_process(0).is_err());
        assert!(use_main_owner(HWND::default()).is_err());
    }

    #[test]
    fn picker_accepts_single_paths_and_never_an_owner_handle() {
        let options: PickerOptions = serde_json::from_value(serde_json::json!({
            "directory": true,
            "defaultPath": "D:/Imports",
        }))
        .unwrap();
        assert!(options.directory && !options.multiple);
        assert_eq!(options.default_path, Some(PathBuf::from("D:/Imports")));
        assert!(serde_json::from_str::<PickerOptions>(r#"{"owner":123}"#).is_err());
    }
}
