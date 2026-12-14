use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::Path, ptr, rc::Rc};

use super::DragMode;

use windows::core::{implement, BOOL, HRESULT, HSTRING};
use windows::Win32::{
    Foundation::{GlobalFree, E_FAIL, HWND},
    System::{
        Com::{
            CoTaskMemFree, IAdviseSink, IDataObject, IDataObject_Impl, IEnumFORMATETC,
            IEnumSTATDATA, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, TYMED_HGLOBAL,
        },
        DataExchange::RegisterClipboardFormatW,
        Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
        Ole::{
            ReleaseStgMedium, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_MOVE,
            DROPEFFECT_NONE,
        },
    },
    UI::Shell::{
        Common::ITEMIDLIST, DragQueryFileW, IShellFolder, SHBindToParent, SHParseDisplayName,
        CFSTR_LOGICALPERFORMEDDROPEFFECT, CFSTR_PERFORMEDDROPEFFECT, CFSTR_PREFERREDDROPEFFECT,
        CFSTR_TARGETCLSID, HDROP,
    },
};

#[derive(Clone, Copy, Default)]
pub(super) struct Feedback {
    performed: Option<DROPEFFECT>,
    logical: Option<DROPEFFECT>,
    target_clsid_reported: bool,
    inconsistent: bool,
}

impl Feedback {
    pub(super) fn confirms_target_move(self, effect: DROPEFFECT) -> bool {
        // An optimized move is completed by the Shell. The ordinary MOVE
        // handshake can require the source to delete the original after a copy.
        !self.target_clsid_reported
            && !self.inconsistent
            && self.logical == Some(DROPEFFECT_MOVE)
            && self.performed == Some(DROPEFFECT_NONE)
            && matches!(effect, DROPEFFECT_NONE | DROPEFFECT_COPY | DROPEFFECT_MOVE)
    }

    fn record(&mut self, logical: bool, effect: Option<DROPEFFECT>) {
        let slot = if logical {
            &mut self.logical
        } else {
            &mut self.performed
        };
        if effect.is_none() || (slot.is_some() && *slot != effect) {
            self.inconsistent = true;
        }
        *slot = effect;
    }
}

struct Pidl(*mut ITEMIDLIST);

impl Drop for Pidl {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

struct FeedbackFormats {
    preferred: u16,
    logical: u16,
    performed: u16,
    target_clsid: u16,
}

impl FeedbackFormats {
    fn register() -> windows::core::Result<Self> {
        let register = |name| {
            let id = unsafe { RegisterClipboardFormatW(name) } as u16;
            if id == 0 {
                Err(windows::core::Error::from_win32())
            } else {
                Ok(id)
            }
        };
        Ok(Self {
            preferred: register(CFSTR_PREFERREDDROPEFFECT)?,
            logical: register(CFSTR_LOGICALPERFORMEDDROPEFFECT)?,
            performed: register(CFSTR_PERFORMEDDROPEFFECT)?,
            target_clsid: register(CFSTR_TARGETCLSID)?,
        })
    }
}

pub(super) fn file_data_object(
    path: &Path,
    hwnd: HWND,
    mode: DragMode,
) -> windows::core::Result<(IDataObject, Rc<Cell<Feedback>>)> {
    let mut absolute = Pidl(ptr::null_mut());
    let mut child = ptr::null_mut();
    let shell: IDataObject = unsafe {
        SHParseDisplayName(&HSTRING::from(path), None, &mut absolute.0, 0, None)?;
        let parent: IShellFolder = SHBindToParent(absolute.0, Some(&mut child))?;
        if child.is_null() {
            return Err(E_FAIL.into());
        }
        parent.GetUIObjectOf(hwnd, &[child.cast_const()], None)?
    };
    if !represents_source_file(&shell, path)? {
        return Err(windows::core::Error::new(
            E_FAIL,
            "The Shell drag object does not represent the source file",
        ));
    }
    let formats = FeedbackFormats::register()?;
    set_preferred_effect(&shell, formats.preferred, mode.effect())?;
    let feedback = Rc::new(Cell::new(Feedback::default()));
    let object = TrackingDataObject {
        shell,
        feedback: feedback.clone(),
        formats,
    };
    Ok((object.into(), feedback))
}

fn global_format(id: u16) -> FORMATETC {
    FORMATETC {
        cfFormat: id,
        ptd: ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    }
}

fn represents_source_file(shell: &IDataObject, path: &Path) -> windows::core::Result<bool> {
    let mut medium = unsafe { shell.GetData(&global_format(CF_HDROP.0)) }?;
    let file = read_file_drop(&medium);
    unsafe { ReleaseStgMedium(&mut medium) };
    Ok(file.is_some_and(|file| matches_source_path(Path::new(&file), path)))
}

fn matches_source_path(dropped: &Path, source: &Path) -> bool {
    use crate::imported_files::{reject_reparse_path, relative_to, validate_local_path};

    if relative_to(dropped, source).is_some_and(|suffix| suffix.as_os_str().is_empty()) {
        return true;
    }
    let canonical_local_path = |path: &Path| {
        validate_local_path(path).ok()?;
        reject_reparse_path(path).ok()?;
        std::fs::canonicalize(path).ok()
    };
    canonical_local_path(dropped)
        .zip(canonical_local_path(source))
        .is_some_and(|(actual, expected)| actual == expected)
}

fn read_file_drop(medium: &STGMEDIUM) -> Option<OsString> {
    if medium.tymed != TYMED_HGLOBAL.0 as u32 {
        return None;
    }
    let drop = HDROP(unsafe { medium.u.hGlobal }.0);
    if unsafe { DragQueryFileW(drop, u32::MAX, None) } != 1 {
        return None;
    }
    let length = unsafe { DragQueryFileW(drop, 0, None) } as usize;
    let mut path = vec![0; length + 1];
    let written = unsafe { DragQueryFileW(drop, 0, Some(&mut path)) } as usize;
    (written == length && length > 0).then(|| OsString::from_wide(&path[..length]))
}

fn set_preferred_effect(
    shell: &IDataObject,
    format: u16,
    effect: DROPEFFECT,
) -> windows::core::Result<()> {
    let memory = unsafe { GlobalAlloc(GMEM_MOVEABLE, size_of::<u32>()) }?;
    let data = unsafe { GlobalLock(memory) }.cast::<u32>();
    if data.is_null() {
        let error = windows::core::Error::from_win32();
        let _ = unsafe { GlobalFree(Some(memory)) };
        return Err(error);
    }
    unsafe { data.write_unaligned(effect.0) };
    let _ = unsafe { GlobalUnlock(memory) };
    let mut medium = STGMEDIUM {
        tymed: TYMED_HGLOBAL.0 as u32,
        ..STGMEDIUM::default()
    };
    medium.u.hGlobal = memory;
    let result = unsafe { shell.SetData(&global_format(format), &medium, true) };
    if result.is_err() {
        unsafe { ReleaseStgMedium(&mut medium) };
    }
    result
}

// Keep the Shell's native file formats (including IDList) and observe feedback.
// The wrapper deliberately exposes no IDataObjectAsyncCapability. A late or
// missing result leaves the catalog entry intact.
#[implement(IDataObject)]
struct TrackingDataObject {
    shell: IDataObject,
    feedback: Rc<Cell<Feedback>>,
    formats: FeedbackFormats,
}

impl IDataObject_Impl for TrackingDataObject_Impl {
    fn GetData(&self, format: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
        unsafe { self.shell.GetData(format) }
    }

    fn GetDataHere(
        &self,
        format: *const FORMATETC,
        medium: *mut STGMEDIUM,
    ) -> windows::core::Result<()> {
        unsafe { self.shell.GetDataHere(format, medium) }
    }

    fn QueryGetData(&self, format: *const FORMATETC) -> HRESULT {
        unsafe { self.shell.QueryGetData(format) }
    }

    fn GetCanonicalFormatEtc(&self, input: *const FORMATETC, output: *mut FORMATETC) -> HRESULT {
        unsafe { self.shell.GetCanonicalFormatEtc(input, output) }
    }

    fn SetData(
        &self,
        format: *const FORMATETC,
        medium: *const STGMEDIUM,
        release: BOOL,
    ) -> windows::core::Result<()> {
        if let (Some(format), Some(medium)) =
            (unsafe { format.as_ref() }, unsafe { medium.as_ref() })
        {
            let mut feedback = self.feedback.get();
            match format.cfFormat {
                id if id == self.formats.performed || id == self.formats.logical => {
                    feedback.record(id == self.formats.logical, read_effect(format, medium));
                }
                // Special targets such as the Recycle Bin must never remove a library entry.
                id if id == self.formats.target_clsid => feedback.target_clsid_reported = true,
                _ => return unsafe { self.shell.SetData(format, medium, release.as_bool()) },
            }
            self.feedback.set(feedback);
            if release.as_bool() {
                let mut owned_medium = unsafe { ptr::read(medium) };
                unsafe { ReleaseStgMedium(&mut owned_medium) };
            }
            return Ok(());
        }
        Err(E_FAIL.into())
    }

    fn EnumFormatEtc(&self, direction: u32) -> windows::core::Result<IEnumFORMATETC> {
        unsafe { self.shell.EnumFormatEtc(direction) }
    }

    fn DAdvise(
        &self,
        format: *const FORMATETC,
        flags: u32,
        sink: windows::core::Ref<'_, IAdviseSink>,
    ) -> windows::core::Result<u32> {
        unsafe { self.shell.DAdvise(format, flags, sink.as_ref()) }
    }

    fn DUnadvise(&self, connection: u32) -> windows::core::Result<()> {
        unsafe { self.shell.DUnadvise(connection) }
    }

    fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> {
        unsafe { self.shell.EnumDAdvise() }
    }
}

fn read_effect(format: &FORMATETC, medium: &STGMEDIUM) -> Option<DROPEFFECT> {
    if format.dwAspect != DVASPECT_CONTENT.0
        || format.lindex != -1
        || medium.tymed != TYMED_HGLOBAL.0 as u32
    {
        return None;
    }
    let memory = unsafe { medium.u.hGlobal };
    if unsafe { GlobalSize(memory) } < size_of::<u32>() {
        return None;
    }
    let data = unsafe { GlobalLock(memory) }.cast::<u32>();
    if data.is_null() {
        return None;
    }
    let effect = DROPEFFECT(unsafe { data.read_unaligned() });
    let _ = unsafe { GlobalUnlock(memory) };
    Some(effect)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_drop_accepts_the_short_directory_alias_but_not_a_different_hard_link() {
        use windows::Win32::Storage::FileSystem::GetShortPathNameW;

        let root = crate::imported_files::tests::TestDirectory::new("drag-out-short-path");
        let directory = HSTRING::from(root.0.as_path());
        let mut buffer = vec![0; unsafe { GetShortPathNameW(&directory, None) } as usize];
        let length = unsafe { GetShortPathNameW(&directory, Some(&mut buffer)) } as usize;
        assert!(length > 0 && length < buffer.len());
        let short_directory = OsString::from_wide(&buffer[..length]);
        let document = root.0.join("工作 文档.txt");
        let alias = Path::new(&short_directory).join("工作 文档.txt");
        let other = root.0.join("另一份文档.txt");
        std::fs::write(&document, b"original").unwrap();
        std::fs::hard_link(&document, &other).unwrap();

        unsafe { windows::Win32::System::Ole::OleInitialize(None) }.unwrap();
        let _ole = super::super::OleApartment;
        let (object, _) = file_data_object(&alias, HWND::default(), DragMode::Copy).unwrap();
        assert!(represents_source_file(&object, &document).unwrap());
        assert!(!represents_source_file(&object, &other).unwrap());
    }

    #[test]
    fn copy_only_drag_exposes_the_original_document_as_a_unicode_file_drop() {
        let root = crate::imported_files::tests::TestDirectory::new("drag-out-copy");
        let document = root.0.join("工作 文档.txt");
        std::fs::write(&document, b"original").unwrap();
        unsafe { windows::Win32::System::Ole::OleInitialize(None) }.unwrap();
        let _ole = super::super::OleApartment;
        let (object, _) = file_data_object(&document, HWND::default(), DragMode::Copy).unwrap();
        let format = global_format(FeedbackFormats::register().unwrap().preferred);
        let mut medium = unsafe { object.GetData(&format) }.unwrap();
        let preferred = read_effect(&format, &medium);
        unsafe { ReleaseStgMedium(&mut medium) };
        assert_eq!(preferred, Some(DROPEFFECT_COPY));
        assert_eq!(DragMode::Copy.effect(), DROPEFFECT_COPY);
        assert_eq!(DragMode::Move.effect(), DROPEFFECT_MOVE);
        assert!(unsafe { object.QueryGetData(&global_format(CF_HDROP.0)) }.is_ok());
        assert!(represents_source_file(&object, &document).unwrap());
    }

    #[test]
    fn shell_data_object_keeps_the_shortcut_file_and_advertises_move() {
        let root =
            std::env::temp_dir().join(format!("desktopgo-drag-out-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let target = root.join("actual-program.exe");
        let shortcut = root.join("测试.lnk");
        std::fs::write(&target, b"temporary fixture").unwrap();

        let result = (|| {
            unsafe { windows::Win32::System::Ole::OleInitialize(None) }.unwrap();
            let _ole = super::super::OleApartment;
            crate::icons::create_shortcut_for_drag_out_test(&shortcut, &target)?;
            let (object, _) = file_data_object(&shortcut, HWND::default(), DragMode::Move)
                .map_err(|e| e.to_string())?;
            assert!(represents_source_file(&object, &shortcut).unwrap());
            assert!(!represents_source_file(&object, &target).unwrap());
            let format = global_format(FeedbackFormats::register().unwrap().preferred);
            let mut medium = unsafe { object.GetData(&format) }.unwrap();
            let preferred = read_effect(&format, &medium);
            unsafe { ReleaseStgMedium(&mut medium) };
            assert_eq!(preferred, Some(DROPEFFECT_MOVE));
            assert_drag_image(&object, &shortcut)?;
            assert!(represents_source_file(&object, &shortcut).unwrap());
            Ok::<(), String>(())
        })();

        let _ = std::fs::remove_file(shortcut);
        let _ = std::fs::remove_file(target);
        let _ = std::fs::remove_dir(root);
        result.unwrap();
    }

    fn assert_drag_image(object: &IDataObject, path: &Path) -> Result<(), String> {
        use crate::icons::DragOutAnchor;

        let id = unsafe { RegisterClipboardFormatW(windows::core::w!("DragImageBits")) } as u16;
        let format = global_format(id);
        if let Ok(mut medium) = unsafe { object.GetData(&format) } {
            let has_bitmap = medium.tymed == TYMED_HGLOBAL.0 as u32
                && unsafe { GlobalSize(medium.u.hGlobal) } >= 24;
            unsafe { ReleaseStgMedium(&mut medium) };
            assert!(!has_bitmap);
        }
        // The production bitmap path works without any source HWND supplying an image.
        let anchor = DragOutAnchor { x: 0.25, y: 0.75 };
        super::super::image::initialize(object, path, HWND::default(), Some(anchor))
            .map_err(|error| error.to_string())?;
        let mut medium = unsafe { object.GetData(&format) }.map_err(|error| error.to_string())?;
        assert_eq!(medium.tymed, TYMED_HGLOBAL.0 as u32);
        let memory = unsafe { medium.u.hGlobal };
        let bytes = unsafe { GlobalSize(memory) };
        assert!(bytes >= 24);
        let data = unsafe { GlobalLock(memory) }.cast::<i32>();
        assert!(!data.is_null());
        let [width, height, x, y] =
            std::array::from_fn(|i| unsafe { data.add(i).read_unaligned() });
        let _ = unsafe { GlobalUnlock(memory) };
        unsafe { ReleaseStgMedium(&mut medium) };
        assert!(width > 0 && height > 0);
        assert!(bytes >= 24 + width as usize * height as usize * 4);
        assert_eq!(x, (anchor.x * f64::from(width - 1)).round() as i32);
        assert_eq!(y, (anchor.y * f64::from(height - 1)).round() as i32);
        Ok(())
    }

    #[test]
    fn only_consistent_shell_optimized_moves_allow_removal() {
        let verified = Feedback {
            performed: Some(DROPEFFECT_NONE),
            logical: Some(DROPEFFECT_MOVE),
            ..Feedback::default()
        };
        assert!(verified.confirms_target_move(DROPEFFECT_NONE));
        // A recipient cannot turn an app copy into library removal by sending
        // the same feedback as a successful Explorer move.
        use super::super::{drop_result, DragResult};
        use windows::Win32::Foundation::DRAGDROP_S_DROP;
        assert_eq!(
            drop_result(DRAGDROP_S_DROP, DragMode::Copy, DROPEFFECT_COPY, verified),
            DragResult::Retained
        );
        assert_eq!(
            drop_result(DRAGDROP_S_DROP, DragMode::Move, DROPEFFECT_NONE, verified),
            DragResult::ShellMoved
        );
        // The Shell can return COPY for an optimized move while reporting MOVE
        // via the logical feedback format. A plain COPY never clears the icon.
        assert!(verified.confirms_target_move(DROPEFFECT_COPY));
        assert!(!Feedback::default().confirms_target_move(DROPEFFECT_MOVE));
        assert!(!Feedback {
            logical: Some(DROPEFFECT_COPY),
            ..verified
        }
        .confirms_target_move(DROPEFFECT_COPY));
        assert!(!Feedback {
            performed: Some(DROPEFFECT_MOVE),
            ..verified
        }
        .confirms_target_move(DROPEFFECT_MOVE));
        assert!(!Feedback {
            target_clsid_reported: true,
            ..verified
        }
        .confirms_target_move(DROPEFFECT_MOVE));
        let mut conflicting = verified;
        conflicting.record(true, Some(DROPEFFECT_COPY));
        conflicting.record(true, Some(DROPEFFECT_MOVE));
        assert!(!conflicting.confirms_target_move(DROPEFFECT_NONE));
    }
}
