//! 鼠标移动消息直接驱动桌面子窗口，仅在后台窗口收不到输入时用定时器补采样。

use std::cell::Cell;

use windows::Win32::Foundation::{HWND, POINT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetCapture, ReleaseCapture, SetCapture, VIRTUAL_KEY, VK_LBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, KillTimer, SetTimer, SM_SWAPBUTTON, WM_CANCELMODE,
    WM_CAPTURECHANGED, WM_LBUTTONUP, WM_MOUSEMOVE, WM_TIMER,
};

use super::{bounds, move_tile, origin, Attachment};

const DRAG_TIMER: usize = 0x4454;
const FALLBACK_INTERVAL_MS: u32 = 32;

#[derive(Clone, Copy)]
struct Drag {
    tile: Attachment,
    grab_offset: POINT,
    last_cursor: POINT,
    primary_button: VIRTUAL_KEY,
}

thread_local! {
    static DRAG: Cell<Option<Drag>> = const { Cell::new(None) };
}

fn cursor_position() -> Result<POINT, String> {
    let mut cursor = POINT::default();
    unsafe { GetCursorPos(&mut cursor) }
        .map_err(|error| format!("Failed to read desktop drag cursor: {error}"))?;
    Ok(cursor)
}

fn difference(a: POINT, b: POINT) -> POINT {
    POINT {
        x: a.x - b.x,
        y: a.y - b.y,
    }
}

fn is_down(key: VIRTUAL_KEY) -> bool {
    (unsafe { GetAsyncKeyState(key.0.into()) }) < 0
}

pub(super) fn start(tile: Attachment) -> Result<(), String> {
    let primary_button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } == 0 {
        VK_LBUTTON
    } else {
        VK_RBUTTON
    };
    if !is_down(primary_button) || DRAG.get().is_some() {
        return Ok(());
    }
    let cursor = cursor_position()?;
    let grab_offset = difference(cursor, origin(bounds(tile.hwnd)?));
    if unsafe { SetTimer(Some(tile.hwnd), DRAG_TIMER, FALLBACK_INTERVAL_MS, None) } == 0 {
        return Err("Failed to start desktop tile drag timer".into());
    }
    unsafe { SetCapture(tile.hwnd) };
    DRAG.set(Some(Drag {
        tile,
        grab_offset,
        last_cursor: cursor,
        primary_button,
    }));
    Ok(())
}

pub(super) fn stop(hwnd: HWND) {
    if DRAG.get().is_none_or(|drag| drag.tile.hwnd != hwnd) {
        return;
    }
    DRAG.set(None);
    unsafe {
        let _ = KillTimer(Some(hwnd), DRAG_TIMER);
        if GetCapture() == hwnd {
            let _ = ReleaseCapture();
        }
    }
}

fn move_to_cursor(mut drag: Drag) -> Result<(), String> {
    let cursor = cursor_position()?;
    if cursor != drag.last_cursor {
        drag.last_cursor = cursor;
        // SetWindowPos 可能同步派发取消捕获消息，先记住位置，避免复活已结束的拖动。
        DRAG.set(Some(drag));
        move_tile(drag.tile, difference(cursor, drag.grab_offset))?;
    }
    Ok(())
}

pub(super) fn handle_message(hwnd: HWND, message: u32, wparam: WPARAM) -> bool {
    let Some(drag) = DRAG.get().filter(|drag| drag.tile.hwnd == hwnd) else {
        return false;
    };
    match message {
        WM_CAPTURECHANGED | WM_CANCELMODE => {
            stop(hwnd);
            return false;
        }
        WM_MOUSEMOVE | WM_LBUTTONUP => {}
        WM_TIMER if wparam.0 == DRAG_TIMER => {}
        _ => return false,
    }
    if let Err(error) = move_to_cursor(drag) {
        log::warn!("Desktop tile drag stopped: {error}");
        stop(hwnd);
    } else if message == WM_LBUTTONUP || !is_down(drag.primary_button) {
        stop(hwnd);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pointer_anchor_survives_coalesced_moves_across_monitors() {
        let start = POINT { x: -310, y: -55 };
        let cursor = POINT { x: -250, y: -30 };
        let offset = difference(cursor, start);
        assert_eq!(difference(cursor, offset), start);
        assert_eq!(
            difference(POINT { x: 65, y: 80 }, offset),
            POINT { x: 5, y: 55 }
        );
    }
}
