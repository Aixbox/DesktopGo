use std::{mem, ptr, time::Duration};

use windows::Win32::{
    Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
            OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        Ole::{CF_HDROP, DROPEFFECT_COPY},
    },
    UI::Shell::{DragQueryFileW, CFSTR_PREFERREDDROPEFFECT, DROPFILES, HDROP},
};

const FILE_FORMAT: u32 = CF_HDROP.0 as u32;

struct Clipboard;

impl Clipboard {
    fn open(owner: Option<HWND>) -> Result<Self, String> {
        for attempt in 0..5 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(10));
            }
            if unsafe { OpenClipboard(owner) }.is_ok() {
                return Ok(Self);
            }
        }
        Err("clipboard_busy".into())
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

struct GlobalBlock {
    handle: HGLOBAL,
}

impl Drop for GlobalBlock {
    fn drop(&mut self) {
        let _ = unsafe { GlobalFree(Some(self.handle)) };
    }
}

impl GlobalBlock {
    fn new(size: usize, write: impl FnOnce(*mut u8)) -> Result<Self, String> {
        let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE, size) }.map_err(|e| e.to_string())?;
        let block = Self { handle };
        let data = unsafe { GlobalLock(handle) };
        if data.is_null() {
            return Err(windows::core::Error::from_win32().to_string());
        }
        write(data.cast());
        let _ = unsafe { GlobalUnlock(handle) };
        Ok(block)
    }

    fn publish(self, format: u32) -> Result<(), String> {
        unsafe { SetClipboardData(format, Some(HANDLE(self.handle.0))) }
            .map_err(|e| e.to_string())?;
        // Windows owns the block only after SetClipboardData succeeds.
        mem::forget(self);
        Ok(())
    }
}

fn file_drop(paths: &[&str]) -> Result<GlobalBlock, String> {
    if paths.is_empty()
        || paths
            .iter()
            .any(|path| path.is_empty() || path.contains('\0'))
    {
        return Err("unavailable".into());
    }
    let mut names = Vec::new();
    for path in paths {
        names.extend(path.encode_utf16());
        names.push(0);
    }
    names.push(0);
    let header = DROPFILES {
        pFiles: size_of::<DROPFILES>() as u32,
        fWide: true.into(),
        ..Default::default()
    };
    let size = size_of::<DROPFILES>() + size_of_val(names.as_slice());
    GlobalBlock::new(size, |data| unsafe {
        data.cast::<DROPFILES>().write_unaligned(header);
        let dest = data.add(size_of::<DROPFILES>()).cast::<u16>();
        ptr::copy_nonoverlapping(names.as_ptr(), dest, names.len());
    })
}

pub(crate) fn copy_files(owner: HWND, paths: &[&str]) -> Result<(), String> {
    // Prepare both blocks before clearing the clipboard. A real owner is required
    // for SetClipboardData after EmptyClipboard.
    let files = file_drop(paths)?;
    let preferred = unsafe { RegisterClipboardFormatW(CFSTR_PREFERREDDROPEFFECT) };
    let copy = GlobalBlock::new(size_of::<u32>(), |data| unsafe {
        data.cast::<u32>().write(DROPEFFECT_COPY.0);
    })?;
    let _clipboard = Clipboard::open(Some(owner))?;
    unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
    files.publish(FILE_FORMAT)?;
    if preferred != 0 {
        // CF_HDROP alone already supports copy. This additional Shell hint is optional.
        let _ = copy.publish(preferred);
    }
    Ok(())
}

pub(crate) fn read_files() -> Result<Vec<String>, String> {
    let _clipboard = Clipboard::open(None)?;
    if unsafe { IsClipboardFormatAvailable(FILE_FORMAT) }.is_err() {
        return Ok(Vec::new());
    }
    // Borrow the HDROP only while the clipboard is open. Never call DragFinish
    // or GlobalFree on this handle, even for an Explorer cut operation.
    let data = unsafe { GetClipboardData(FILE_FORMAT) }.map_err(|e| e.to_string())?;
    Ok(read_drop(HDROP(data.0)))
}

fn read_drop(drop: HDROP) -> Vec<String> {
    let count = unsafe { DragQueryFileW(drop, u32::MAX, None) };
    (0..count)
        .map(|index| {
            let length = unsafe { DragQueryFileW(drop, index, None) } as usize;
            if !(1..=32767).contains(&length) {
                return String::new();
            }
            let mut buffer = vec![0; length + 1];
            let written = unsafe { DragQueryFileW(drop, index, Some(&mut buffer)) } as usize;
            if written != length {
                return String::new();
            }
            // An invalid name counts as one failed item. Never substitute another path.
            String::from_utf16(&buffer[..length]).unwrap_or_default()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_reads_unicode_file_lists_without_using_the_system_clipboard() {
        let paths = [r"C:\测试 文件\📄.txt", r"D:\资料夹", r"D:\folder\app.lnk"];
        for selection in [&paths[..1], &paths[..]] {
            let block = file_drop(selection).unwrap();
            assert_eq!(read_drop(HDROP(block.handle.0)), selection);
        }
        assert!(file_drop(&[]).is_err());
        assert!(file_drop(&["a\0b"]).is_err());
    }
}
