pub(crate) mod boundary;
mod data;
mod drop_source;
mod image;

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

// Reveal the actual desktop or Explorer under maximized and always-on-top modes.
// ShowWindow leaves the existing window placement and topmost setting intact.
struct HiddenSource(HWND);

impl Drop for HiddenSource {
    fn drop(&mut self) {
        if unsafe { IsWindow(Some(self.0)) }.as_bool() {
            let _ = unsafe { ShowWindow(self.0, SW_SHOWNA) };
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DragResult {
    Cancelled,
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
    effect: &mut DROPEFFECT,
) -> HRESULT {
    // The bitmap is already on the data object. A null source HWND lets the
    // Shell supply its generic drag image if we could not obtain a file icon.
    unsafe {
        SHDoDragDrop(
            HWND::default(),
            object.as_raw(),
            source.as_raw(),
            DROPEFFECT_MOVE | DROPEFFECT_COPY,
            effect,
        )
    }
}

pub(crate) fn drag_file(
    path: &Path,
    hwnd: HWND,
    anchor: Option<DragOutAnchor>,
) -> Result<DragResult, String> {
    let error = |error: windows::core::Error| format!("Windows file drag failed: {error}");
    if !drop_source::primary_button_pressed() || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return Ok(DragResult::Cancelled);
    }
    unsafe { OleInitialize(None) }.map_err(error)?;
    let _ole = OleApartment;
    let (object, feedback) = data::file_data_object(path, hwnd).map_err(error)?;
    let source = drop_source::new();
    if let Err(error) = image::initialize(&object, path, hwnd, anchor) {
        log::debug!("Could not attach a custom Windows file drag image: {error}");
    }
    drop_source::release_source_capture(hwnd);
    if !drop_source::primary_button_pressed() {
        return Ok(DragResult::Cancelled);
    }
    let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
    let _hidden_source = HiddenSource(hwnd);
    if unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return Err("Could not hide the DesktopGo launchpad for the file drag".into());
    }
    if !drop_source::primary_button_pressed() {
        return Ok(DragResult::Cancelled);
    }
    let mut effect = DROPEFFECT_NONE;
    let result = start_shell_drag(&object, &source, &mut effect);
    if result == DRAGDROP_S_CANCEL {
        return Ok(DragResult::Cancelled);
    }
    result.ok().map_err(error)?;
    if result == DRAGDROP_S_DROP && feedback.get().confirms_target_move(effect) {
        return Ok(DragResult::ShellMoved);
    }
    Ok(DragResult::Retained)
}
