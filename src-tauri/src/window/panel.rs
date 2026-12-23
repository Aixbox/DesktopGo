use crate::window_style::{build_window_bootstrap_script, window_size_with_shadow};
use tauri::{Emitter, Manager};

pub(super) struct Options<'a> {
    pub label: &'static str,
    pub url: &'a str,
    pub title: &'a str,
    pub size: (f64, f64),
    pub minimum: (f64, f64),
}

pub(super) fn build(app: &tauri::AppHandle, options: Options<'_>) -> Result<(), String> {
    let label = options.label;
    let icon = crate::native_icon::from_ico(crate::window_icon::MAX_WINDOW_ICON_SIZE)
        .map_err(|error| format!("Failed to load {label} window icon: {error}"))?;
    let (width, height) = window_size_with_shadow(options.size.0, options.size.1);
    let (minimum_width, minimum_height) =
        window_size_with_shadow(options.minimum.0, options.minimum.1);
    let url = tauri::WebviewUrl::App(options.url.into());
    let window = tauri::WebviewWindowBuilder::new(app, label, url)
        .title(options.title)
        .icon(icon)
        .map_err(|error| format!("Failed to configure {label} window icon: {error}"))?
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Err(error) = crate::window_icon::refresh(&window) {
                    log::warn!("Failed to refresh {label} window icon: {error}");
                }
                if let Err(error) = window.set_skip_taskbar(false) {
                    log::warn!("Failed to add {label} window to taskbar: {error}");
                }
            }
        })
        .inner_size(width, height)
        .min_inner_size(minimum_width, minimum_height)
        .background_color(tauri::utils::config::Color(0, 0, 0, 0))
        .transparent(true)
        .center()
        .resizable(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .visible(false)
        .initialization_script(build_window_bootstrap_script(app, false))
        .build()
        .map_err(|error| format!("Failed to create {label} window: {error}"))?;
    crate::window_icon::install(&window)
        .map_err(|error| format!("Failed to install {label} window icon: {error}"))?;
    apply_frame(&window);
    Ok(())
}

pub(super) fn apply_frame(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        if let Err(error) = crate::window_style::disable_window_corner_preference(window) {
            log::warn!("{error}");
        }
        if let Err(error) = crate::window_style::remove_native_window_border(window) {
            log::warn!("{error}");
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

pub(crate) fn create_ai_window(app: &tauri::AppHandle, title: &str) -> Result<(), String> {
    if app.get_webview_window("ai").is_some() {
        return Ok(());
    }
    build(
        app,
        Options {
            label: "ai",
            url: "index.html?page=ai",
            title,
            size: (640.0, 760.0),
            minimum: (440.0, 460.0),
        },
    )?;
    if let Some(chat) = app.get_webview_window("ai") {
        let handle = app.clone();
        chat.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let _ = handle.emit_to("main", "desktopgo:ai-closed", ());
            }
        });
        let _ = app.emit_to("main", "desktopgo:ai-opened", ());
    }
    Ok(())
}
