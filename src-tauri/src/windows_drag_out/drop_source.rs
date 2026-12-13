use std::{cell::Cell, rc::Rc};

use super::{target, DragMode};
use windows::core::{implement, BOOL, HRESULT};
use windows::Win32::{
    Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, S_OK},
    System::{
        Ole::{IDropSource, IDropSource_Impl, DROPEFFECT},
        SystemServices::{MK_RBUTTON, MODIFIERKEYS_FLAGS},
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetCapture, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
        },
        WindowsAndMessaging::{GetSystemMetrics, IsChild, SM_SWAPBUTTON},
    },
};

#[implement(IDropSource)]
struct FileDropSource {
    mode: DragMode,
    can_move: bool,
    retarget: Rc<Cell<bool>>,
}

pub(super) fn new(mode: DragMode, can_move: bool) -> (IDropSource, Rc<Cell<bool>>) {
    let retarget = Rc::new(Cell::new(false));
    let source = FileDropSource {
        mode,
        can_move,
        retarget: retarget.clone(),
    };
    (source.into(), retarget)
}

pub(super) fn primary_button_pressed() -> bool {
    let key = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    (unsafe { GetAsyncKeyState(i32::from(key.0)) }) < 0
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
        let (decision, retarget) = drag_decision(escape.as_bool(), keys, pressed, || {
            self.mode != target::current_mode(self.can_move)
        });
        self.retarget.set(retarget);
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
    mode_changed: impl FnOnce() -> bool,
) -> (HRESULT, bool) {
    if escape || keys.contains(MK_RBUTTON) {
        (DRAGDROP_S_CANCEL, false)
    } else if mode_changed() {
        // Never deliver the previous target's effect after a last-moment switch.
        (DRAGDROP_S_CANCEL, pressed)
    } else if pressed {
        (S_OK, false)
    } else {
        (DRAGDROP_S_DROP, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::SystemServices::MK_CONTROL;

    #[test]
    fn switch_effects_only_while_the_same_drag_is_held() {
        let no_keys = MODIFIERKEYS_FLAGS::default();
        let decide =
            |escape, keys, pressed, changed| drag_decision(escape, keys, pressed, || changed);
        assert_eq!(decide(false, no_keys, true, false), (S_OK, false));
        assert_eq!(
            decide(false, no_keys, false, false),
            (DRAGDROP_S_DROP, false)
        );
        assert_eq!(
            decide(false, no_keys, true, true),
            (DRAGDROP_S_CANCEL, true)
        );
        assert_eq!(
            decide(false, MK_CONTROL, true, true),
            (DRAGDROP_S_CANCEL, true)
        );
        assert_eq!(
            decide(false, no_keys, false, true),
            (DRAGDROP_S_CANCEL, false)
        );
        assert_eq!(
            decide(true, no_keys, true, true),
            (DRAGDROP_S_CANCEL, false)
        );
        assert_eq!(
            decide(false, MK_RBUTTON, true, true),
            (DRAGDROP_S_CANCEL, false)
        );
    }
}
