use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::Emitter;
use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ScreenToClient,
    UI::WindowsAndMessaging::{GetClientRect, GetCursorPos, IsWindowVisible, SM_CXDRAG, SM_CYDRAG},
};

type Watch = (String, Arc<AtomicBool>);
static WATCH: Mutex<Option<Watch>> = Mutex::new(None);
const EVENT: &str = "desktopgo://icon-drag-out-boundary";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    pub icon_id: String,
    pub pointer_id: i32,
    pub token: String,
}

pub(crate) fn threshold(window: &tauri::WebviewWindow) -> Result<[f64; 2], String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
    let to_css =
        |metric| f64::from(unsafe { GetSystemMetricsForDpi(metric, dpi) }) * 96.0 / f64::from(dpi);
    Ok([to_css(SM_CXDRAG), to_css(SM_CYDRAG)])
}

pub(crate) fn register(window: tauri::WebviewWindow, candidate: Candidate) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let stopped = Arc::new(AtomicBool::new(false));
    let mut watch = WATCH.lock().map_err(|error| error.to_string())?;
    if let Some((_, previous)) = watch.replace((candidate.token.clone(), stopped.clone())) {
        previous.store(true, Ordering::Release);
    }

    let spawned = thread::Builder::new()
        .name("icon-drag-boundary".into())
        .spawn(move || {
            let hwnd = HWND(hwnd as *mut _);
            let deadline = Instant::now() + Duration::from_secs(12);
            while !stopped.load(Ordering::Acquire) && Instant::now() < deadline {
                if !super::drop_source::primary_button_pressed()
                    || !unsafe { IsWindowVisible(hwnd) }.as_bool()
                {
                    break;
                }
                if cursor_outside_client(hwnd) {
                    let mut watch = WATCH.lock().unwrap_or_else(|error| error.into_inner());
                    if watch
                        .as_ref()
                        .is_some_and(|(token, _)| token == &candidate.token)
                    {
                        *watch = None;
                        drop(watch);
                        let _ = window.emit(EVENT, candidate.clone());
                    }
                    return;
                }
                thread::sleep(Duration::from_millis(16));
            }
            cancel(&candidate.token);
        });
    if let Err(error) = spawned {
        *watch = None;
        return Err(error.to_string());
    }
    Ok(())
}

pub(crate) fn cancel(token: &str) {
    let mut watch = WATCH.lock().unwrap_or_else(|error| error.into_inner());
    if watch.as_ref().is_some_and(|(active, _)| active == token) {
        if let Some((_, stopped)) = watch.take() {
            stopped.store(true, Ordering::Release);
        }
    }
}

fn cursor_outside_client(hwnd: HWND) -> bool {
    let mut cursor = POINT::default();
    let mut client = RECT::default();
    unsafe {
        GetCursorPos(&mut cursor).is_ok()
            && GetClientRect(hwnd, &mut client).is_ok()
            && ScreenToClient(hwnd, &mut cursor).as_bool()
            && outside_client(cursor, client)
    }
}

fn outside_client(p: POINT, rect: RECT) -> bool {
    rect.right > rect.left
        && rect.bottom > rect.top
        && (p.x < rect.left || p.x >= rect.right || p.y < rect.top || p.y >= rect.bottom)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_edges_use_win32_exclusive_right_and_bottom() {
        let client = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        for (x, y, outside) in [
            (0, 0, false),
            (1919, 1039, false),
            (-1, 400, true),
            (1920, 400, true),
            (300, -1, true),
            (300, 1040, true),
        ] {
            assert_eq!(outside_client(POINT { x, y }, client), outside);
        }
        assert!(!outside_client(POINT { x: -1, y: 0 }, RECT::default()));
    }
}
