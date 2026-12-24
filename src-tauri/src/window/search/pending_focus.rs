//! Windows can show a topmost window without granting it the foreground. In that
//! case clicking the *same* foreground app never sends search WM_ACTIVATE.

use std::{
    cell::Cell,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON},
        WindowsAndMessaging::{
            GetAncestor, GetCursorPos, GetForegroundWindow, GetWindowRect, IsWindowVisible,
            KillTimer, SetTimer, GA_ROOTOWNER,
        },
    },
};

pub(super) const TIMER: usize = 0x4453;
const INTERVAL_MS: u32 = 24;
const RETRY_FOR: Duration = Duration::from_millis(140);

#[derive(Clone, Copy)]
struct Pending {
    previous: HWND,
    deadline: Instant,
}

#[derive(Debug, PartialEq)]
enum Step {
    Retry,
    Wait,
    Dismiss,
}

impl Pending {
    fn step(&mut self, foreground: HWND, clicked_outside: bool, now: Instant) -> Step {
        if clicked_outside {
            return Step::Dismiss;
        }
        // Windows may report no foreground briefly during a transfer.
        if foreground.is_invalid() {
            return Step::Wait;
        }
        if self.previous.is_invalid() {
            self.previous = foreground;
        }
        if self.previous != foreground {
            Step::Dismiss
        } else if now < self.deadline {
            Step::Retry
        } else {
            Step::Wait
        }
    }
}

thread_local! {
    static PENDING: Cell<Option<Pending>> = const { Cell::new(None) };
}

fn owns_foreground(hwnd: HWND, foreground: HWND) -> bool {
    foreground == hwnd || unsafe { GetAncestor(foreground, GA_ROOTOWNER) } == hwnd
}

pub(super) fn verify(hwnd: HWND) {
    let previous = unsafe { GetForegroundWindow() };
    if owns_foreground(hwnd, previous) {
        return;
    }
    // Discard any click predating this shortcut. Only sample while activation
    // is pending; a normal focused search uses no timer.
    let _ = mouse_pressed();
    if unsafe { SetTimer(Some(hwnd), TIMER, INTERVAL_MS, None) } != 0 {
        PENDING.set(Some(Pending {
            previous,
            deadline: Instant::now() + RETRY_FOR,
        }));
    }
}

pub(super) fn stop(hwnd: HWND) {
    if PENDING.take().is_some() {
        unsafe {
            let _ = KillTimer(Some(hwnd), TIMER);
        }
    }
}

fn mouse_pressed() -> bool {
    [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
        .into_iter()
        .map(|key| unsafe { GetAsyncKeyState(key.0.into()) })
        .fold(0, |state, key| state | key)
        != 0
}

fn outside(hwnd: HWND) -> bool {
    let mut cursor = POINT::default();
    let mut rect = RECT::default();
    (unsafe { GetCursorPos(&mut cursor).is_ok() && GetWindowRect(hwnd, &mut rect).is_ok() })
        && (!(rect.left..rect.right).contains(&cursor.x)
            || !(rect.top..rect.bottom).contains(&cursor.y))
}

// Runs on the window thread. A click or foreground change ends the retries
// before they can take focus away from the user's new target.
pub(super) fn tick(hwnd: HWND) -> bool {
    let Some(mut pending) = PENDING.get() else {
        return false;
    };
    let foreground = unsafe { GetForegroundWindow() };
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() || owns_foreground(hwnd, foreground) {
        stop(hwnd);
        return false;
    }
    let step = pending.step(foreground, mouse_pressed() && outside(hwnd), Instant::now());
    PENDING.set(Some(pending));
    match step {
        Step::Dismiss => true,
        Step::Wait => false,
        Step::Retry => {
            unsafe {
                crate::window::bring_window_to_foreground(hwnd);
            }
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clicking_the_unchanged_foreground_still_dismisses_after_retries_expire() {
        let now = Instant::now();
        let deadline = now + RETRY_FOR;
        let previous = HWND(1usize as _);
        let mut pending = Pending { previous, deadline };
        assert_eq!(pending.step(previous, false, now), Step::Retry);
        assert_eq!(pending.step(previous, false, deadline), Step::Wait);
        assert_eq!(pending.step(previous, true, deadline), Step::Dismiss);
    }

    #[test]
    fn a_new_foreground_or_outside_click_preempts_activation() {
        let now = Instant::now();
        let mut pending = Pending {
            previous: HWND::default(),
            deadline: now + RETRY_FOR,
        };
        let first = HWND(1usize as _);
        assert_eq!(pending.step(HWND::default(), false, now), Step::Wait);
        assert_eq!(pending.step(first, false, now), Step::Retry);
        assert_eq!(pending.step(first, true, now), Step::Dismiss);
        assert_eq!(pending.step(HWND(2usize as _), false, now), Step::Dismiss);
    }
}
