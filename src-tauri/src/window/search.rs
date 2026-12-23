//! The global shortcut owns a single independent, initially hidden WebView.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::{activate_webview_window, build_window_bootstrap_script, window_size_with_shadow};

const LABEL: &str = "search";
const WIDTH: f64 = 640.0;
const INPUT_HEIGHT: f64 = 64.0;
const RESULTS_HEIGHT: f64 = 448.0;

pub(crate) trait SearchWindow {
    fn request_search_window(&self);
}

impl SearchWindow for AppHandle {
    fn request_search_window(&self) {
        let app = self.clone();
        // Building a WebView inside the shortcut callback can block the event loop.
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = open(&app) {
                log::error!("Failed to open DesktopGo search: {error}");
            }
        });
    }
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    // A second release during cold start must not build another window with the same label.
    static BUILD: Mutex<()> = Mutex::new(());
    let _guard = BUILD.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.emit_to(LABEL, "search:open", ());
    }

    let (width, height) = window_size_with_shadow(WIDTH, INPUT_HEIGHT);
    let window = tauri::WebviewWindowBuilder::new(
        app,
        LABEL,
        tauri::WebviewUrl::App("index.html?page=search".into()),
    )
    .title("DesktopGo Search")
    .initialization_script(build_window_bootstrap_script(app, false))
    .inner_size(width, height)
    .center()
    .background_color(tauri::utils::config::Color(0, 0, 0, 0))
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build()?;
    super::panel::apply_frame(&window);
    Ok(())
}

fn place(window: &WebviewWindow, expanded: bool) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    if !expanded && window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    let height = if expanded {
        RESULTS_HEIGHT
    } else {
        INPUT_HEIGHT
    };
    let (width, height) = window_size_with_shadow(WIDTH, height);
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .and_then(|()| window.center())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn set_search_window_expanded(
    window: WebviewWindow,
    expanded: bool,
) -> Result<(), String> {
    place(&window, expanded)
}

// The input and the reopen listener are mounted before the first reveal.
#[tauri::command]
pub(crate) fn show_search_window(window: WebviewWindow) -> Result<(), String> {
    place(&window, false)?;
    window.show().map_err(|error| error.to_string())?;
    activate_webview_window(&window)?;
    // Focus the WebView2 child, without invoking tao's native window focus fallback.
    window
        .as_ref()
        .set_focus()
        .map_err(|error| error.to_string())
}
