//! Cross-volume folder transfers. Windows MoveFileEx can copy a file between
//! volumes but cannot do the same for a directory. Publish one complete tree
//! with a same-volume rename, then retire only the source entries we copied.

use std::{
    fs::{self, File, OpenOptions},
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
};

use same_file::Handle;
use uuid::Uuid;
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            CopyFileW, FileDispositionInfo, FileDispositionInfoEx, SetFileInformationByHandle,
            DELETE, FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
            FILE_DISPOSITION_INFO, FILE_DISPOSITION_INFO_EX, FILE_DISPOSITION_INFO_EX_FLAGS,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        },
    },
};

use super::{
    check_path_relationship, display_path, is_missing, is_reparse_point, reject_reparse_path,
    ImportError,
};

struct Entry {
    relative: PathBuf,
    source: Handle,
    children: Option<usize>,
}

pub(super) fn transfer(
    source: &Path,
    destination: &Path,
    move_path: &impl Fn(&Path, &Path, bool) -> io::Result<()>,
) -> Result<(), ImportError> {
    check_path_relationship(source, destination)?;
    let parent = destination.parent().ok_or("找不到导入目录。")?;
    let stage = parent.join(format!(".desktopgo-move-{}", Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|error| format!("无法创建导入临时目录：{error}"))?;
    let mut entries = Vec::new();
    let result = copy_tree(source, &stage, &mut entries)
        .and_then(|()| validate_tree(source, &stage, &entries))
        .and_then(|()| {
            move_path(&stage, destination, false)
                .map_err(|error| format!("无法保存到 {}：{error}", display_path(destination)))
        });
    if let Err(error) = result {
        let mut message = format!("跨盘移动失败，原文件夹已保留。{error}");
        if !discard_copies(&stage, &entries) {
            message.push_str(&format!(" 临时副本位于 {}。", display_path(&stage)));
        }
        return Err(message.into());
    }
    // A new child may have appeared between verification and publication.
    // Check again before removing even the first original in that case.
    validate_tree(source, destination, &entries)
        .and_then(|()| retire_source(source, entries).map_err(|e| e.to_string()))
        .map_err(|error| ImportError::FolderRecovery {
            folder_recovery: format!(
                "目标文件夹已保存到 {}，但未能清理原位置 {}。请检查两处文件：{error}",
                display_path(destination),
                display_path(source)
            ),
        })
}

fn copy_tree(source: &Path, stage: &Path, entries: &mut Vec<Entry>) -> Result<(), String> {
    let mut pending = vec![PathBuf::new()];
    while let Some(relative) = pending.pop() {
        let from = source.join(&relative);
        let to = stage.join(&relative);
        let describe = |error| format!("无法复制 {}：{error}", display_path(&from));
        let metadata = fs::symlink_metadata(&from).map_err(describe)?;
        if is_reparse_point(&metadata) || !(metadata.is_file() || metadata.is_dir()) {
            return Err(format!("无法移动链接或特殊项目：{}", display_path(&from)));
        }
        let (handle, children) = if metadata.is_dir() {
            let handle = lock_for_removal(&from, true).map_err(describe)?;
            let start = pending.len();
            for entry in fs::read_dir(&from).map_err(describe)? {
                pending.push(relative.join(entry.map_err(describe)?.file_name()));
            }
            if !relative.as_os_str().is_empty() {
                fs::create_dir(&to).map_err(describe)?;
            }
            (handle, Some(pending.len() - start))
        } else {
            (copy_file(&from, &to).map_err(describe)?, None)
        };
        entries.push(Entry {
            relative,
            source: handle,
            children,
        });
    }
    Ok(())
}

// Prevent edits and replacement while CopyFileW preserves Windows file streams
// and attributes. Keep a read lock across the switch to a delete-capable handle.
fn copy_file(from: &Path, to: &Path) -> io::Result<Handle> {
    let mut reader = OpenOptions::new();
    reader
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    let guard = reader.share_mode(FILE_SHARE_READ.0).open(from)?;
    let metadata = guard.metadata()?;
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return Err(io::Error::other("源文件类型已更改"));
    }
    let identity = Handle::from_file(
        reader
            .share_mode((FILE_SHARE_READ | FILE_SHARE_DELETE).0)
            .open(from)?,
    )?;
    unsafe { CopyFileW(&HSTRING::from(from), &HSTRING::from(to), true) }?;
    drop(guard);
    let result = lock_for_removal(from, false).and_then(|handle| {
        if identity != handle || fs::symlink_metadata(to)?.len() != metadata.len() {
            return Err(io::Error::other("复制期间文件发生变化"));
        }
        Ok(handle)
    });
    if result.is_err() {
        let _ = fs::remove_file(to);
    }
    result
}

fn lock_for_removal(path: &Path, directory: bool) -> io::Result<Handle> {
    let share = if directory {
        FILE_SHARE_READ | FILE_SHARE_WRITE
    } else {
        FILE_SHARE_READ
    };
    let file = OpenOptions::new()
        .access_mode((DELETE | FILE_READ_ATTRIBUTES).0)
        .custom_flags((FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).0)
        .share_mode(share.0)
        .open(path)?;
    let metadata = file.metadata()?;
    if is_reparse_point(&metadata) || metadata.is_dir() != directory {
        return Err(io::Error::other("源项目类型已更改"));
    }
    Handle::from_file(file)
}

fn validate_tree(source: &Path, stage: &Path, entries: &[Entry]) -> Result<(), String> {
    reject_reparse_path(stage)?;
    for entry in entries {
        let staged = stage.join(&entry.relative);
        let metadata = fs::symlink_metadata(&staged).map_err(|e| e.to_string())?;
        if is_reparse_point(&metadata) || metadata.is_dir() != entry.children.is_some() {
            return Err("临时目录的内容已更改，请重试。".into());
        }
        if let Some(expected) = entry.children {
            for dir in [source.join(&entry.relative), staged] {
                let count = fs::read_dir(dir)
                    .and_then(|mut children| {
                        children.try_fold(0usize, |n, child| child.map(|_| n + 1))
                    })
                    .map_err(|e| e.to_string())?;
                if count != expected {
                    return Err("复制期间文件夹内容发生变化，请重试。".into());
                }
            }
        } else if metadata.len()
            != entry
                .source
                .as_file()
                .metadata()
                .map_err(|e| e.to_string())?
                .len()
        {
            return Err(format!("复制的文件大小不一致：{}", display_path(&staged)));
        }
    }
    Ok(())
}

// Never recursively delete a source path: a file added during the operation
// must survive. An unexpected non-empty directory will simply fail removal.
fn retire_source(source: &Path, entries: Vec<Entry>) -> io::Result<()> {
    for entry in entries.into_iter().rev() {
        mark_for_removal(entry.source.as_file())?;
    }
    if !is_missing(source) {
        return Err(io::Error::other("原文件夹仍被占用"));
    }
    Ok(())
}

fn mark_for_removal(file: &File) -> io::Result<()> {
    let handle = HANDLE(file.as_raw_handle());
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    let result = unsafe {
        SetFileInformationByHandle(
            handle,
            FileDispositionInfo,
            (&raw const info).cast(),
            size_of_val(&info) as u32,
        )
    };
    if result.is_err() && file.metadata()?.permissions().readonly() {
        let info = FILE_DISPOSITION_INFO_EX {
            Flags: FILE_DISPOSITION_INFO_EX_FLAGS(
                FILE_DISPOSITION_FLAG_DELETE.0 | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE.0,
            ),
        };
        unsafe {
            SetFileInformationByHandle(
                handle,
                FileDispositionInfoEx,
                (&raw const info).cast(),
                size_of_val(&info) as u32,
            )
        }?;
        return Ok(());
    }
    result.map_err(Into::into)
}

fn discard_copies(stage: &Path, entries: &[Entry]) -> bool {
    for entry in entries.iter().rev() {
        let path = stage.join(&entry.relative);
        if reject_reparse_path(&path).is_err() {
            continue;
        }
        if entry.children.is_some() {
            let _ = fs::remove_dir(path);
        } else {
            let _ = fs::remove_file(path);
        }
    }
    let _ = fs::remove_dir(stage);
    is_missing(stage)
}

#[cfg(test)]
mod tests;
