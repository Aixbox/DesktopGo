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
    Graphics::Gdi::{MonitorFromPoint, ScreenToClient, MONITOR_DEFAULTTONULL},
    UI::WindowsAndMessaging::{GetClientRect, GetCursorPos, IsWindowVisible, SM_CXDRAG, SM_CYDRAG},
};

type Watch = (String, Arc<AtomicBool>);
static WATCH: Mutex<Option<Watch>> = Mutex::new(None);
const EVENT: &str = "desktopgo://icon-drag-out-boundary";
const SCREEN_EDGE_DWELL: Duration = Duration::from_millis(180);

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
    use tauri::Manager;
    if !crate::imported_files::move_dropped_files_enabled(window.app_handle()) {
        return Err("Moving files is disabled in Settings".into());
    }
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
            let mut edge_since = None;
            while !stopped.load(Ordering::Acquire) {
                if !super::drop_source::primary_button_pressed()
                    || !unsafe { IsWindowVisible(hwnd) }.as_bool()
                {
                    break;
                }
                if reached_boundary(cursor_position(hwnd), &mut edge_since, Instant::now()) {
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

#[derive(Debug, PartialEq, Eq)]
enum Position {
    Inside,
    Outside,
    BlockedEdge,
}

fn reached_boundary(position: Position, since: &mut Option<Instant>, now: Instant) -> bool {
    match position {
        Position::Outside => true,
        Position::Inside => {
            *since = None;
            false
        }
        Position::BlockedEdge => now.duration_since(*since.get_or_insert(now)) >= SCREEN_EDGE_DWELL,
    }
}

fn cursor_position(hwnd: HWND) -> Position {
    let mut screen = POINT::default();
    let mut client = RECT::default();
    if unsafe { GetCursorPos(&mut screen) }.is_err()
        || unsafe { GetClientRect(hwnd, &mut client) }.is_err()
    {
        return Position::Inside;
    }
    let mut cursor = screen;
    if !unsafe { ScreenToClient(hwnd, &mut cursor) }.as_bool() {
        return Position::Inside;
    }
    classify_position(cursor, client, |dx, dy| {
        let beyond = POINT {
            x: screen.x + dx,
            y: screen.y + dy,
        };
        unsafe { MonitorFromPoint(beyond, MONITOR_DEFAULTTONULL) }.is_invalid()
    })
}

// Windows clamps the cursor to the last pixel of a display. Only treat that
// pixel as an exit when no neighbouring monitor allows an actual crossing.
fn classify_position(p: POINT, rect: RECT, blocked: impl Fn(i32, i32) -> bool) -> Position {
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return Position::Inside;
    }
    if p.x < rect.left || p.x >= rect.right || p.y < rect.top || p.y >= rect.bottom {
        return Position::Outside;
    }
    if (p.x == rect.left && blocked(-1, 0))
        || (p.x == rect.right - 1 && blocked(1, 0))
        || (p.y == rect.top && blocked(0, -1))
        || (p.y == rect.bottom - 1 && blocked(0, 1))
    {
        return Position::BlockedEdge;
    }
    Position::Inside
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
            assert_eq!(
                classify_position(POINT { x, y }, client, |_, _| false) == Position::Outside,
                outside
            );
        }
        assert_eq!(
            classify_position(POINT { x: -1, y: 0 }, RECT::default(), |_, _| true),
            Position::Inside
        );
    }

    #[test]
    fn full_screen_requires_a_continuous_hold_at_an_impassable_edge() {
        let client = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };
        let right = POINT { x: 1919, y: 400 };
        let edge = classify_position(right, client, |dx, dy| (dx, dy) == (1, 0));
        assert_eq!(edge, Position::BlockedEdge);
        assert_eq!(
            classify_position(right, client, |_, _| false),
            Position::Inside
        );
        let now = Instant::now();
        let mut since = None;
        assert!(!reached_boundary(edge, &mut since, now));
        assert!(!reached_boundary(Position::Inside, &mut since, now));
        assert!(!reached_boundary(
            Position::BlockedEdge,
            &mut since,
            now + SCREEN_EDGE_DWELL
        ));
        assert!(reached_boundary(
            Position::BlockedEdge,
            &mut since,
            now + 2 * SCREEN_EDGE_DWELL
        ));
    }
}
