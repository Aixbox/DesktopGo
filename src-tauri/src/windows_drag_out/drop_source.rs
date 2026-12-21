use std::{cell::Cell, rc::Rc};

use super::{boundary, target, DragMode};
use windows::core::{implement, BOOL, HRESULT};
use windows::Win32::{
    Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, S_OK},
    System::{
        Ole::{IDropSource, IDropSource_Impl, DROPEFFECT},
        SystemServices::{MK_RBUTTON, MODIFIERKEYS_FLAGS},
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetCapture, ReleaseCapture, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
        },
        WindowsAndMessaging::{GetSystemMetrics, IsChild, SM_SWAPBUTTON},
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Continuation {
    Stop,
    Retarget,
    Reenter([i32; 2]),
}

#[implement(IDropSource)]
struct FileDropSource {
    mode: DragMode,
    can_move: bool,
    return_window: Option<HWND>,
    continuation: Rc<Cell<Continuation>>,
}

pub(super) fn new(
    mode: DragMode,
    can_move: bool,
    return_window: Option<HWND>,
) -> (IDropSource, Rc<Cell<Continuation>>) {
    let continuation = Rc::new(Cell::new(Continuation::Stop));
    let source = FileDropSource {
        mode,
        can_move,
        return_window,
        continuation: continuation.clone(),
    };
    (source.into(), continuation)
}

pub(super) fn primary_button_pressed() -> bool {
    let key = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    (unsafe { GetAsyncKeyState(i32::from(key.0)) }) < 0
}

pub(super) fn cancel_pressed() -> bool {
    let secondary = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_LBUTTON
    } else {
        VK_RBUTTON
    };
    unsafe { GetAsyncKeyState(VK_ESCAPE.0.into()) < 0 || GetAsyncKeyState(secondary.0.into()) < 0 }
}

pub(super) fn release_source_capture(source: HWND) {
    // A WebView child may still own Win32 capture when JS releases DOM capture.
    // Give OLE a clean capture while the mouse button is still physically down.
    let capture = unsafe { GetCapture() };
    if !capture.is_invalid() && (capture == source || unsafe { IsChild(source, capture) }.as_bool())
    {
        let _ = unsafe { ReleaseCapture() };
    }
}

impl IDropSource_Impl for FileDropSource_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        // OLE can first observe a WebView capture-change message without MK_LBUTTON.
        let pressed = primary_button_pressed();
        let point = self.return_window.and_then(boundary::reentry_point);
        let (decision, continuation) =
            drag_decision(escape.as_bool(), keys, pressed, point, || {
                self.mode != target::current_mode(self.can_move)
            });
        self.continuation.set(continuation);
        decision
    }

    fn GiveFeedback(&self, _: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

fn drag_decision(
    escape: bool,
    keys: MODIFIERKEYS_FLAGS,
    pressed: bool,
    point: Option<[i32; 2]>,
    mode_changed: impl FnOnce() -> bool,
) -> (HRESULT, Continuation) {
    use Continuation::{Reenter, Retarget, Stop};
    if escape || keys.contains(MK_RBUTTON) {
        (DRAGDROP_S_CANCEL, Stop)
    } else if let Some(point) = point {
        // Never deliver a drop to the previous Shell target during reentry.
        (
            DRAGDROP_S_CANCEL,
            if pressed { Reenter(point) } else { Stop },
        )
    } else if mode_changed() {
        // Never deliver the previous target's effect after a last-moment switch.
        (DRAGDROP_S_CANCEL, if pressed { Retarget } else { Stop })
    } else if pressed {
        (S_OK, Stop)
    } else {
        (DRAGDROP_S_DROP, Stop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::SystemServices::MK_CONTROL;
    use Continuation::{Reenter, Retarget, Stop};

    #[test]
    fn switch_effects_only_while_the_same_drag_is_held() {
        let no_keys = MODIFIERKEYS_FLAGS::default();
        let decide =
            |escape, keys, pressed, changed| drag_decision(escape, keys, pressed, None, || changed);
        assert_eq!(decide(false, no_keys, true, false), (S_OK, Stop));
        assert_eq!(
            decide(false, no_keys, false, false),
            (DRAGDROP_S_DROP, Stop)
        );
        assert_eq!(
            decide(false, no_keys, true, true),
            (DRAGDROP_S_CANCEL, Retarget)
        );
        assert_eq!(
            decide(false, MK_CONTROL, true, true),
            (DRAGDROP_S_CANCEL, Retarget)
        );
        assert_eq!(
            decide(false, no_keys, false, true),
            (DRAGDROP_S_CANCEL, Stop)
        );
        assert_eq!(decide(true, no_keys, true, true), (DRAGDROP_S_CANCEL, Stop));
        assert_eq!(
            decide(false, MK_RBUTTON, true, true),
            (DRAGDROP_S_CANCEL, Stop)
        );
    }

    #[test]
    fn reentry_cancels_shell_drop_and_only_resumes_the_held_gesture() {
        let point = [90, 60];
        let no_keys = MODIFIERKEYS_FLAGS::default();
        for (escape, keys, pressed, expected) in [
            (false, no_keys, true, Reenter(point)),
            (false, MK_CONTROL, true, Reenter(point)),
            (true, no_keys, true, Stop),
            (false, MK_RBUTTON, true, Stop),
            (false, no_keys, false, Stop),
        ] {
            assert_eq!(
                drag_decision(escape, keys, pressed, Some(point), || panic!("retarget")),
                (DRAGDROP_S_CANCEL, expected)
            );
        }
    }
}
