//! Windows foreground ownership and WebView2 keyboard focus are separate.
//! A visible topmost window can have neither, even with a focused DOM input.

use std::{
    cell::Cell,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, SendInput, INPUT, INPUT_MOUSE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
        },
        WindowsAndMessaging::{
            GetAncestor, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetWindowRect,
            IsChild, IsWindowVisible, KillTimer, SetForegroundWindow, SetTimer, GA_ROOTOWNER,
            GUITHREADINFO,
        },
    },
};

pub(super) const TIMER: usize = 0x4453;
const INTERVAL_MS: u32 = 16;
const RETRY_FOR: Duration = Duration::from_millis(250);

#[derive(Clone, Copy)]
struct Pending {
    hwnd: HWND,
    previous: HWND,
    deadline: Instant,
}

#[derive(Debug, PartialEq)]
enum Step {
    Retry,
    FocusWebview,
    Stop,
    Wait,
    Dismiss,
}

impl Pending {
    fn step(
        &mut self,
        foreground: HWND,
        clicked_outside: bool,
        now: Instant,
        child_focused: bool,
    ) -> Step {
        if clicked_outside {
            return Step::Dismiss;
        }
        if foreground == self.hwnd {
            let just_activated = self.previous != self.hwnd;
            self.previous = self.hwnd;
            return if just_activated || (now < self.deadline && !child_focused) {
                Step::FocusWebview
            } else {
                Step::Stop
            };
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

fn owned_popup(hwnd: HWND, foreground: HWND) -> bool {
    !foreground.is_invalid()
        && foreground != hwnd
        && unsafe { GetAncestor(foreground, GA_ROOTOWNER) } == hwnd
}

fn webview_has_focus(hwnd: HWND) -> bool {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // Query the foreground input queue, not the calling thread's local active window.
    unsafe {
        GetGUIThreadInfo(0, &mut info).is_ok()
            && info.hwndActive == hwnd
            && IsChild(hwnd, info.hwndFocus).as_bool()
    }
}

fn request_foreground_input(hwnd: HWND, previous: HWND, deadline: Instant) {
    // A low-level double-Ctrl gesture doesn't get WM_HOTKEY's foreground grant.
    // Like PowerToys' WindowHelpers, send one empty INPUT_MOUSE record: no keys,
    // movement, buttons or wheel. Keep potentially slow input hooks off the UI thread.
    let (target, previous) = (hwnd.0 as isize, previous.0 as isize);
    tauri::async_runtime::spawn_blocking(move || unsafe {
        if Instant::now() >= deadline
            || GetForegroundWindow().0 as isize != previous
            || !IsWindowVisible(HWND(target as _)).as_bool()
        {
            return;
        }
        let input = INPUT {
            r#type: INPUT_MOUSE,
            ..Default::default()
        };
        SendInput(&[input], size_of::<INPUT>() as i32);
    });
}

// Only called on an explicit shortcut reveal. The timer also checks the child
// after the first MoveFocus, in case WebView2 wasn't ready when the host appeared.
pub(super) fn begin(hwnd: HWND) -> bool {
    let previous = unsafe { GetForegroundWindow() };
    if owned_popup(hwnd, previous) {
        return false;
    }
    // Discard clicks predating the shortcut, before attempting activation.
    let _ = mouse_pressed();
    let deadline = Instant::now() + RETRY_FOR;
    let accepted = previous == hwnd || unsafe { crate::window::bring_window_to_foreground(hwnd) };
    let foreground = unsafe { GetForegroundWindow() };
    if !accepted && foreground == previous && !previous.is_invalid() {
        request_foreground_input(hwnd, previous, deadline);
    }
    if unsafe { SetTimer(Some(hwnd), TIMER, INTERVAL_MS, None) } != 0 {
        PENDING.set(Some(Pending {
            hwnd,
            previous: if foreground == hwnd { hwnd } else { previous },
            deadline,
        }));
    }
    foreground == hwnd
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
pub(super) fn tick(hwnd: HWND, focus: impl FnOnce()) -> bool {
    let Some(mut pending) = PENDING.get().filter(|p| p.hwnd == hwnd) else {
        return false;
    };
    let foreground = unsafe { GetForegroundWindow() };
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() || owned_popup(hwnd, foreground) {
        stop(hwnd);
        return false;
    }
    let step = pending.step(
        foreground,
        mouse_pressed() && outside(hwnd),
        Instant::now(),
        foreground == hwnd && webview_has_focus(hwnd),
    );
    PENDING.set(Some(pending));
    match step {
        Step::Dismiss => return true,
        Step::FocusWebview => focus(),
        Step::Wait => {}
        Step::Stop => stop(hwnd),
        Step::Retry => {
            let _ = unsafe { SetForegroundWindow(hwnd) };
            // Activation can synchronously hide or deactivate the window.
            if unsafe { GetForegroundWindow() } == hwnd && PENDING.get().is_some() {
                pending.previous = hwnd;
                PENDING.set(Some(pending));
                focus();
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clicking_the_unchanged_foreground_still_dismisses_after_retries_expire() {
        let now = Instant::now();
        let deadline = now + RETRY_FOR;
        let previous = HWND(1usize as _);
        let mut pending = Pending {
            hwnd: HWND(3usize as _),
            previous,
            deadline,
        };
        assert_eq!(pending.step(previous, false, now, false), Step::Retry);
        assert_eq!(pending.step(previous, false, deadline, false), Step::Wait);
        assert_eq!(pending.step(previous, true, deadline, false), Step::Dismiss);
    }

    #[test]
    fn a_new_foreground_or_outside_click_preempts_activation() {
        let now = Instant::now();
        let mut pending = Pending {
            hwnd: HWND(3usize as _),
            previous: HWND::default(),
            deadline: now + RETRY_FOR,
        };
        let first = HWND(1usize as _);
        assert_eq!(pending.step(HWND::default(), false, now, false), Step::Wait);
        assert_eq!(pending.step(first, false, now, false), Step::Retry);
        assert_eq!(pending.step(first, true, now, false), Step::Dismiss);
        assert_eq!(
            pending.step(HWND(2usize as _), false, now, false),
            Step::Dismiss
        );
    }

    #[test]
    fn delayed_foreground_must_hand_keyboard_focus_to_the_webview() {
        let now = Instant::now();
        let hwnd = HWND(3usize as _);
        let previous = HWND(1usize as _);
        let mut pending = Pending {
            hwnd,
            previous,
            deadline: now + RETRY_FOR,
        };
        assert_eq!(pending.step(previous, false, now, false), Step::Retry);
        assert_eq!(pending.step(hwnd, false, now, false), Step::FocusWebview);
        assert_eq!(pending.step(hwnd, false, now, false), Step::FocusWebview);
        assert_eq!(pending.step(hwnd, false, now, true), Step::Stop);
        assert_eq!(pending.step(previous, false, now, false), Step::Dismiss);
    }

    #[test]
    fn host_focus_alone_is_insufficient_but_repair_stops_at_the_deadline() {
        let now = Instant::now();
        let hwnd = HWND(3usize as _);
        let mut pending = Pending {
            hwnd,
            previous: hwnd,
            deadline: now + RETRY_FOR,
        };
        assert_eq!(pending.step(hwnd, false, now, false), Step::FocusWebview);
        assert_eq!(
            pending.step(hwnd, false, now + RETRY_FOR, false),
            Step::Stop
        );
    }
}
