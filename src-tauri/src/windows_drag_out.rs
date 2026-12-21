pub(crate) mod boundary;
mod data;
mod drop_source;
mod image;
mod target;

use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

use windows::{
    core::{Interface, HRESULT},
    Win32::{
        Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, HWND},
        System::{
            Com::IDataObject,
            Ole::{
                IDropSource, OleInitialize, OleUninitialize, DROPEFFECT, DROPEFFECT_COPY,
                DROPEFFECT_MOVE, DROPEFFECT_NONE,
            },
        },
        UI::WindowsAndMessaging::{IsWindow, IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOWNA},
    },
};

use crate::icons::DragOutAnchor;

static ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_active() -> bool {
    ACTIVE.load(Ordering::Acquire)
}

pub(crate) struct DragSession;

impl DragSession {
    pub(crate) fn start() -> Result<Self, String> {
        ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "A file drag is already in progress".to_string())?;
        Ok(Self)
    }
}

impl Drop for DragSession {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::Release);
    }
}

struct OleApartment;

impl Drop for OleApartment {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

// Keep the original placement and z-order. Only an accepted drop may leave
// the launchpad hidden; failures, Escape and unsupported targets restore it.
struct HiddenSource {
    restore: Option<HWND>,
}

impl HiddenSource {
    fn begin(hwnd: HWND, hide: bool) -> Result<Self, String> {
        if !hide {
            return Ok(Self { restore: None });
        }
        let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
        if unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return Err("Could not hide the DesktopGo launchpad for the file drag".into());
        }
        Ok(Self {
            restore: Some(hwnd),
        })
    }

    fn finish(&mut self, result: DragResult) {
        if matches!(result, DragResult::Retained | DragResult::ShellMoved) {
            self.restore = None;
        }
    }
}

impl Drop for HiddenSource {
    fn drop(&mut self) {
        if let Some(hwnd) = self.restore {
            if unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                let _ = unsafe { ShowWindow(hwnd, SW_SHOWNA) };
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct DragOptions {
    pub can_move: bool,
    pub hide_window: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DragMode {
    Copy,
    Move,
}

impl DragMode {
    fn effect(self) -> DROPEFFECT {
        match self {
            Self::Copy => DROPEFFECT_COPY,
            Self::Move => DROPEFFECT_MOVE,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DragResult {
    Cancelled,
    Reentered([i32; 2]),
    Retained,
    ShellMoved,
}

// The generated wrapper discards successful HRESULTs, including the distinction
// between DRAGDROP_S_CANCEL and DRAGDROP_S_DROP.
#[link(name = "shell32")]
extern "system" {
    fn SHDoDragDrop(
        hwnd: HWND,
        object: *mut std::ffi::c_void,
        source: *mut std::ffi::c_void,
        allowed_effects: DROPEFFECT,
        effect: *mut DROPEFFECT,
    ) -> HRESULT;
}

fn start_shell_drag(
    object: &IDataObject,
    source: &IDropSource,
    mode: DragMode,
    effect: &mut DROPEFFECT,
) -> HRESULT {
    // The bitmap is already on the data object. A null source HWND lets the
    // Shell supply its generic drag image if we could not obtain a file icon.
    unsafe {
        SHDoDragDrop(
            HWND::default(),
            object.as_raw(),
            source.as_raw(),
            mode.effect(),
            effect,
        )
    }
}

pub(crate) fn drag_file(
    path: &Path,
    hwnd: HWND,
    anchor: Option<DragOutAnchor>,
    options: DragOptions,
) -> Result<DragResult, String> {
    let error = |error: windows::core::Error| format!("Windows file drag failed: {error}");
    if !drop_source::primary_button_pressed() || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return Ok(DragResult::Cancelled);
    }
    unsafe { OleInitialize(None) }.map_err(error)?;
    let _ole = OleApartment;
    drop_source::release_source_capture(hwnd);
    if !drop_source::primary_button_pressed() {
        return Ok(DragResult::Cancelled);
    }
    let mut hidden = HiddenSource::begin(hwnd, options.hide_window)?;
    let result = drag_to_target(path, hwnd, anchor, options).map_err(error)?;
    hidden.finish(result);
    Ok(result)
}

fn drag_to_target(
    path: &Path,
    hwnd: HWND,
    anchor: Option<DragOutAnchor>,
    options: DragOptions,
) -> windows::core::Result<DragResult> {
    // Only direct grid gestures supply a grab anchor. Menu drags start inside the window.
    let return_window = (anchor.is_some() && !options.hide_window).then_some(hwnd);
    // The allowed effects passed to OLE are immutable. When crossing between
    // Explorer and another app, renegotiate while the same button is down.
    // Never present a MOVE-capable drag to a chat app at drop time.
    while drop_source::primary_button_pressed() {
        let mode = target::current_mode(options.can_move);
        let (object, feedback) = data::file_data_object(path, hwnd, mode)?;
        let (source, continuation) = drop_source::new(mode, options.can_move, return_window);
        if let Err(error) = image::initialize(&object, path, hwnd, anchor) {
            log::debug!("Could not attach a custom Windows file drag image: {error}");
        }
        if !drop_source::primary_button_pressed() {
            break;
        }
        let mut effect = DROPEFFECT_NONE;
        let result = start_shell_drag(&object, &source, mode, &mut effect);
        if result == DRAGDROP_S_CANCEL {
            return Ok(match continuation.get() {
                drop_source::Continuation::Retarget => continue,
                drop_source::Continuation::Reenter(point) => DragResult::Reentered(point),
                drop_source::Continuation::Stop => DragResult::Cancelled,
            });
        }
        result.ok()?;
        return Ok(drop_result(result, mode, effect, feedback.get()));
    }
    Ok(DragResult::Cancelled)
}

fn drop_result(
    result: HRESULT,
    mode: DragMode,
    effect: DROPEFFECT,
    feedback: data::Feedback,
) -> DragResult {
    if result != DRAGDROP_S_DROP {
        return DragResult::Cancelled;
    }
    if mode == DragMode::Move && feedback.confirms_target_move(effect) {
        return DragResult::ShellMoved;
    }
    if effect == DROPEFFECT_NONE {
        return DragResult::Cancelled;
    }
    DragResult::Retained
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_open_skips_window_operations_and_hide_restores_only_on_cancel_or_rejection() {
        let mut visible = HiddenSource::begin(HWND::default(), false).unwrap();
        assert!(visible.restore.is_none());
        for (status, effect, restore) in [
            (DRAGDROP_S_CANCEL, DROPEFFECT_COPY, true),
            (DRAGDROP_S_DROP, DROPEFFECT_NONE, true),
            (DRAGDROP_S_DROP, DROPEFFECT_COPY, false),
        ] {
            let result = drop_result(status, DragMode::Copy, effect, data::Feedback::default());
            visible.finish(result);
            assert!(visible.restore.is_none());
            let mut hidden = HiddenSource {
                restore: Some(HWND::default()),
            };
            hidden.finish(result);
            assert_eq!(hidden.restore.is_some(), restore);
        }
    }
}
