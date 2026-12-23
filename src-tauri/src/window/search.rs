//! The global shortcut owns a single independent, initially hidden WebView.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use super::{
    activate_webview_window, build_window_bootstrap_script, clamp_to_work_area,
    window_size_with_shadow,
};
use crate::window_geometry::{center_position_in_layout, resolve_display_layout};
use crate::DisplayLayout;

const LABEL: &str = "search";
const DEACTIVATED: &str = "search:deactivated";
const WIDTH: f64 = 640.0;
const INPUT_HEIGHT: f64 = 52.0;
const EXPANDED_HEIGHT: f64 = 576.0;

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
    #[cfg(not(windows))]
    {
        let app = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Focused(false)) {
                let _ = app.emit_to(LABEL, DEACTIVATED, ());
            }
        });
    }
    Ok(())
}

enum Placement {
    Show,
    Expand,
    Collapse,
}

fn bounds(
    layout: &DisplayLayout,
    placement: Placement,
) -> (PhysicalSize<u32>, Option<PhysicalPosition<i32>>) {
    let scale = f64::from(layout.scale_milli) / 1000.0;
    let size_for = |height| {
        let (width, height) = window_size_with_shadow(WIDTH, height);
        let size = tauri::LogicalSize::new(width, height).to_physical::<u32>(scale);
        let (width, height) = clamp_to_work_area(size.width, size.height, layout);
        PhysicalSize::new(width, height)
    };

    match placement {
        Placement::Show => {
            // Anchor the input at the top of the centered results, without reserving their space.
            let full = size_for(EXPANDED_HEIGHT);
            let (x, y) = center_position_in_layout(layout, full.width, full.height);
            (size_for(INPUT_HEIGHT), Some(PhysicalPosition::new(x, y)))
        }
        Placement::Expand => (size_for(EXPANDED_HEIGHT), None),
        Placement::Collapse => (size_for(INPUT_HEIGHT), None),
    }
}

fn place(window: &WebviewWindow, placement: Placement) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    if matches!(placement, Placement::Show) && window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    let layout = resolve_display_layout(window).ok_or("Failed to locate the search display")?;
    let (size, position) = bounds(&layout, placement);
    window.set_size(size).map_err(|error| error.to_string())?;
    if let Some(position) = position {
        window
            .set_position(position)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_search_window_expanded(
    window: WebviewWindow,
    expanded: bool,
) -> Result<(), String> {
    let placement = if expanded {
        Placement::Expand
    } else {
        Placement::Collapse
    };
    place(&window, placement)
}

// The input and the reopen listener are mounted before the first reveal.
#[tauri::command]
pub(crate) fn show_search_window(window: WebviewWindow) -> Result<(), String> {
    place(&window, Placement::Show)?;
    #[cfg(windows)]
    activation::watch(&window)?;
    window.show().map_err(|error| error.to_string())?;
    activate_webview_window(&window)?;
    // Focus the WebView2 child, without invoking tao's native window focus fallback.
    window
        .as_ref()
        .set_focus()
        .map_err(|error| error.to_string())
}

// WebView2 can lose focus to a child control and then miss the next top-level deactivation.
#[cfg(windows)]
mod activation {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetForegroundWindow, GA_ROOTOWNER, WA_INACTIVE, WM_ACTIVATE, WM_NCDESTROY,
    };

    thread_local! {
        static OWNER: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
    }

    pub(super) fn watch(window: &WebviewWindow) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        // The same procedure and ID update the existing subclass on a shortcut reopen.
        if !unsafe { SetWindowSubclass(hwnd, Some(on_message), 1, 0) }.as_bool() {
            return Err("Failed to watch search window activation".into());
        }
        OWNER.replace(Some(window.app_handle().clone()));
        Ok(())
    }

    unsafe extern "system" fn on_message(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        _: usize,
    ) -> LRESULT {
        match message {
            WM_ACTIVATE if wparam.0 as u16 as u32 == WA_INACTIVE => {
                if let Some(app) = OWNER.with_borrow(Clone::clone) {
                    let _ = app.emit_to(LABEL, DEACTIVATED, ());
                }
            }
            WM_NCDESTROY => {
                OWNER.take();
                let _ = RemoveWindowSubclass(hwnd, Some(on_message), id);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }

    pub(super) fn check(window: &WebviewWindow, restore_input: bool) -> Result<bool, String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        if !window.is_visible().map_err(|error| error.to_string())? {
            return Ok(false);
        }
        let mut active = unsafe { GetForegroundWindow() };
        if active.is_invalid() {
            active = unsafe { GetActiveWindow() };
        }
        if active != hwnd {
            // Owned popups belong to search, but must retain their keyboard focus.
            return Ok(unsafe { GetAncestor(active, GA_ROOTOWNER) } == hwnd);
        }
        if restore_input {
            window
                .as_ref()
                .set_focus()
                .map_err(|error| error.to_string())?;
        }
        Ok(true)
    }
}

#[cfg(windows)]
pub(crate) fn active(window: &WebviewWindow) -> bool {
    activation::check(window, false).unwrap_or(false)
}

#[tauri::command]
pub(crate) fn check_search_window_focus(
    window: WebviewWindow,
    restore_input: bool,
) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Expected the standalone search window".into());
    }
    #[cfg(windows)]
    return activation::check(&window, restore_input);
    #[cfg(not(windows))]
    {
        let _ = restore_input;
        window.is_focused().map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_placements(
        layout: &DisplayLayout,
        anchor: (i32, i32),
        compact: (u32, u32),
        expanded: (u32, u32),
    ) {
        assert_eq!(
            bounds(layout, Placement::Show),
            (compact.into(), Some(anchor.into()))
        );
        assert_eq!(bounds(layout, Placement::Expand), (expanded.into(), None));
        assert_eq!(bounds(layout, Placement::Collapse), (compact.into(), None));
    }

    #[test]
    fn only_show_positions_the_window_and_centers_the_expanded_frame() {
        let layout = DisplayLayout {
            monitor: None,
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            scale_milli: 1000,
        };
        assert_placements(&layout, (636, 228), (648, 60), (648, 584));
    }

    #[test]
    fn reopening_uses_the_scaled_work_area_including_negative_offsets() {
        let layout = DisplayLayout {
            monitor: None,
            x: -1920,
            y: -1040,
            width: 1920,
            height: 1040,
            scale_milli: 1250,
        };
        assert_placements(&layout, (-1365, -885), (810, 75), (810, 730));
    }

    #[test]
    fn small_work_area_limits_both_width_and_expansion_before_centering() {
        let layout = DisplayLayout {
            monitor: None,
            x: 48,
            y: 32,
            width: 800,
            height: 600,
            scale_milli: 1500,
        };
        assert_placements(&layout, (48, 32), (800, 90), (800, 600));
    }
}
