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
    UI::WindowsAndMessaging::{
        GetClientRect, GetCursorPos, IsChild, IsWindowVisible, WindowFromPoint, SM_CXDRAG,
        SM_CYDRAG,
    },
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

#[derive(Clone, Serialize)]
struct Notice {
    #[serde(flatten)]
    candidate: Candidate,
    action: Action,
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Exit,
    Cancel,
    Release([i32; 2]),
}

pub(crate) fn threshold(window: &tauri::WebviewWindow) -> Result<[f64; 2], String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
    let to_css =
        |metric| f64::from(unsafe { GetSystemMetricsForDpi(metric, dpi) }) * 96.0 / f64::from(dpi);
    Ok([to_css(SM_CXDRAG), to_css(SM_CYDRAG)])
}

pub(crate) fn register(
    window: tauri::WebviewWindow,
    candidate: Candidate,
    resumed: bool,
) -> Result<(), String> {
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
                if let Some(action) = poll(hwnd, resumed, &mut edge_since) {
                    let mut watch = WATCH.lock().unwrap_or_else(|error| error.into_inner());
                    if watch
                        .as_ref()
                        .is_some_and(|(token, _)| token == &candidate.token)
                    {
                        *watch = None;
                        drop(watch);
                        if resumed || action == Action::Exit {
                            let _ = window.emit(EVENT, Notice { candidate, action });
                        }
                    }
                    return;
                }
                thread::sleep(Duration::from_millis(16));
            }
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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

struct Cursor {
    point: [i32; 2],
    over_source: bool,
    position: Position,
}

impl Cursor {
    fn reentry(&self) -> Option<[i32; 2]> {
        // The last pixel itself initiated an edge drag. Wait for a move back in.
        (self.position == Position::Inside && self.over_source).then_some(self.point)
    }

    fn release(&self) -> Action {
        if self.position != Position::Outside && self.over_source {
            Action::Release(self.point)
        } else {
            Action::Cancel
        }
    }
}

pub(super) fn reentry_point(hwnd: HWND) -> Option<[i32; 2]> {
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return None;
    }
    cursor_position(hwnd, true)?.reentry()
}

fn poll(hwnd: HWND, resumed: bool, edge_since: &mut Option<Instant>) -> Option<Action> {
    if !unsafe { IsWindowVisible(hwnd) }.as_bool()
        || (resumed && super::drop_source::cancel_pressed())
    {
        return Some(Action::Cancel);
    }
    let pressed = super::drop_source::primary_button_pressed();
    let Some(cursor) = cursor_position(hwnd, resumed) else {
        return Some(Action::Cancel);
    };
    if !pressed {
        // OLE may have consumed WebView capture and the corresponding pointerup.
        return Some(if resumed {
            cursor.release()
        } else {
            Action::Cancel
        });
    }
    let outside = resumed && !cursor.over_source;
    (outside || reached_boundary(cursor.position, edge_since, Instant::now()))
        .then_some(Action::Exit)
}

fn cursor_position(hwnd: HWND, hit_test: bool) -> Option<Cursor> {
    let mut screen = POINT::default();
    let mut client = RECT::default();
    unsafe { GetCursorPos(&mut screen) }.ok()?;
    unsafe { GetClientRect(hwnd, &mut client) }.ok()?;
    let mut cursor = screen;
    if client.right <= client.left
        || client.bottom <= client.top
        || !unsafe { ScreenToClient(hwnd, &mut cursor) }.as_bool()
    {
        return None;
    }
    let position = classify_position(cursor, client, |dx, dy| {
        let beyond = POINT {
            x: screen.x + dx,
            y: screen.y + dy,
        };
        unsafe { MonitorFromPoint(beyond, MONITOR_DEFAULTTONULL) }.is_invalid()
    });
    // Desktop tile mode parents the launchpad to the Shell. Test the exact
    // source or a WebView descendant, not the root window or just its bounds.
    let over_source = hit_test
        && position != Position::Outside
        && unsafe {
            let hit = WindowFromPoint(screen);
            hit == hwnd || IsChild(hwnd, hit).as_bool()
        };
    Some(Cursor {
        point: [cursor.x, cursor.y],
        over_source,
        position,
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
    fn covered_client_and_blocked_edges_do_not_restart_the_grid_drag() {
        let point = [25, 80];
        let mut cursor = Cursor {
            point,
            over_source: false,
            position: Position::Inside,
        };
        assert_eq!(cursor.reentry(), None);
        assert_eq!(cursor.release(), Action::Cancel);
        cursor.over_source = true;
        assert_eq!(cursor.reentry(), Some(point));
        assert_eq!(cursor.release(), Action::Release(point));
        cursor.position = Position::BlockedEdge;
        assert_eq!(cursor.reentry(), None);
        cursor.position = Position::Outside;
        assert_eq!(cursor.release(), Action::Cancel);
    }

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
