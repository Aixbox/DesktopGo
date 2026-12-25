mod manual;
mod rollback;
use super::delta;
use crate::hidden_icons::EditAccess;
use crate::icons::deletion::{Batch, Guard, Mode, CONFLICT};
pub(crate) use manual::manual_snapshot;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::icons::models::{IconMutationTarget, InvalidIconEntry, SnapshotIconItem};

use super::super::item::is_web_url;
use super::super::operation_log::{record, Action, Record, SourceResult};
use super::super::source::IconSource;
use super::super::storage::{
    load_icon_library_snapshot, lock_icon_library, lock_icon_library_for_edit,
    max_snapshot_display_order, read_icon_snapshot, remove_cached_icon_file, write_icon_snapshot,
};
use super::super::view::{invalid_icon_reason, invalid_icon_reason_for_entry};
use super::import::icon_entry_dir_windows;
use crate::icons::search_icon_plan::{is_special_shell_path, is_uwp_shell_path};

const DELETE_SOURCE_SETTING_KEY: &str = "deleteIconSourceFile";
const DELETE_NEW_FILE_SOURCE_SETTING_KEY: &str = "deleteNewFileSource";

#[cfg(test)]
mod tests;

pub(in crate::icons) fn scan_invalid_icons_windows(
    app_handle: &tauri::AppHandle,
    audit_ids: Option<Vec<String>>,
) -> Result<Vec<InvalidIconEntry>, String> {
    if let Some(ids) = audit_ids {
        let expected = ids.len();
        let items = super::super::storage::audit_items(app_handle, ids)?;
        if items.len() != expected {
            // Disappeared or no longer visible: absence of an issue is not proof
            // that every requested row was inspected.
            return Err("Icon audit scope changed".into());
        }
        return Ok(items
            .into_iter()
            .filter_map(|item| {
                let reason = super::super::view::audit_icon_reason(&item)?;
                Some(InvalidIconEntry {
                    id: item.id,
                    reason: reason.into(),
                    hidden: false,
                    name: String::new(),
                    path: String::new(),
                    target_path: String::new(),
                })
            })
            .collect());
    }
    let mut invalid_icons = Vec::new();
    let snapshot = {
        let _library = lock_icon_library()?;
        load_icon_library_snapshot(app_handle)?
    };
    for item in snapshot.icons.into_iter().filter(|item| !item.hidden) {
        let Some(reason) = invalid_icon_reason(&item) else {
            continue;
        };
        invalid_icons.push(InvalidIconEntry {
            id: item.id,
            name: item.name,
            path: item.path,
            target_path: item.target_path,
            reason: reason.to_string(),
            hidden: item.hidden,
        });
    }

    invalid_icons.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.path.to_lowercase().cmp(&right.path.to_lowercase()))
    });
    Ok(invalid_icons)
}

pub(in crate::icons) fn validate_icon_path_for_launch_windows(
    app_handle: &tauri::AppHandle,
    path: &str,
    icon_id: Option<&str>,
) -> Result<(), String> {
    let _library = lock_icon_library()?;
    let snapshot = load_icon_library_snapshot(app_handle)?;
    if let Some(reason) = invalid_icon_reason_for_entry(&snapshot, path, icon_id) {
        let description = match reason {
            "entry_missing" => "entry does not exist",
            "target_unresolved" => "shortcut target cannot be resolved",
            _ => "target does not exist",
        };
        return Err(format!("Cannot open invalid icon: {description}"));
    }
    Ok(())
}

fn set_icons_hidden_state_in_snapshot_windows(
    app_handle: &tauri::AppHandle,
    source: IconSource,
    id_set: &HashSet<String>,
    hidden: bool,
) -> Result<usize, String> {
    let _library = lock_icon_library_for_edit()?;
    if id_set.is_empty() {
        return Ok(0);
    }

    let mut snapshot = match read_icon_snapshot(app_handle, source)? {
        Some(snapshot) => snapshot,
        None => return Ok(0),
    };
    let mut max_display_order = if hidden {
        0
    } else {
        max_snapshot_display_order(&snapshot)
    };

    let mut changes = Vec::new();
    for item in &mut snapshot.icons {
        if id_set.contains(&item.id) && item.hidden != hidden {
            item.hidden = hidden;
            if !hidden {
                max_display_order = max_display_order.saturating_add(1);
                item.display_order = max_display_order;
            }
            changes.push(Record::for_icon(
                item,
                if hidden { Action::Hide } else { Action::Unhide },
            ));
        }
    }

    let changed_count = changes.len();
    if changed_count > 0 {
        write_icon_snapshot(app_handle, source, &snapshot)?;
        record(app_handle, changes, &snapshot.icons);
    }

    Ok(changed_count)
}

fn delete_icons_in_snapshot_windows(
    app_handle: &tauri::AppHandle,
    id_set: &HashSet<String>,
    preserve_source_files: bool,
    grant: &EditAccess<'_>,
    guard: &Guard,
) -> Result<usize, String> {
    let hidden = grant.hidden();
    grant.check()?;
    if id_set.is_empty() {
        return Ok(0);
    }

    let source = IconSource::Library;
    let mut snapshot = match guard {
        Guard::Manual(batch, expected) => manual::verify(app_handle, batch, expected)?,
        Guard::Managed(token) | Guard::Rollback(token, _) => delta::guarded_snapshot(
            app_handle,
            Some(id_set.iter().next().ok_or("entry-conflict")?),
            token,
        )?,
        Guard::Legacy => match read_icon_snapshot(app_handle, source)? {
            Some(snapshot) => snapshot,
            None => return Ok(0),
        },
    };

    let mut removed_items = Vec::new();
    snapshot.icons.retain(|item| {
        if item.hidden == hidden && id_set.contains(&item.id) {
            removed_items.push(item.clone());
            false
        } else {
            true
        }
    });

    if removed_items.is_empty() {
        return Ok(0);
    }

    if matches!(guard, Guard::Rollback(..)) && removed_items[0].item_type != "website" {
        return Err(CONFLICT.into());
    }
    let manual = match guard {
        Guard::Manual(batch, _) => Some(batch),
        _ => None,
    };
    grant.check()?;
    let managed_entry_dir = icon_entry_dir_windows(app_handle)?;
    let (outcomes, result) = delete_items_filtered(
        &removed_items,
        &managed_entry_dir,
        |item| remove_cached_icon_file(app_handle, &item.icon),
        || match manual {
            Some(batch) => manual_policy(batch),
            None => (
                DeletePolicy {
                    preserve: preserve_source_files,
                    all: read_delete_source_setting(app_handle),
                    new: read_delete_new_file_source_setting(app_handle),
                },
                None,
            ),
        },
        delete_paths_to_recycle_bin,
    );
    let result = result.and_then(|()| write_icon_snapshot(app_handle, source, &snapshot));
    let count = removed_items.len();
    let uncertain = manual.is_some()
        && outcomes.iter().any(|v| {
            matches!(
                v,
                SourceResult::Missing | SourceResult::RecycleFailed | SourceResult::Unconfirmed
            )
        });
    let records = deletion_records(&removed_items, outcomes, result.is_ok());
    if hidden {
        snapshot.icons.extend(removed_items);
    }
    record(app_handle, records, &snapshot.icons);
    if manual.is_some() && (uncertain || result.is_err()) {
        return Err("deletion-incomplete".into());
    }
    result.map(|()| count)
}

fn deletion_records(
    items: &[SnapshotIconItem],
    outcomes: Vec<SourceResult>,
    saved: bool,
) -> Vec<Record> {
    items
        .iter()
        .zip(outcomes)
        .map(|(item, source)| Record::for_icon(item, Action::Delete { saved, source }))
        .collect()
}

struct DeletePolicy {
    preserve: bool,
    all: bool,
    new: bool,
}

type SourcePolicy<'a> = (DeletePolicy, Option<HashSet<&'a str>>);

fn manual_policy(batch: &Batch) -> SourcePolicy<'_> {
    let approved: HashSet<_> = batch
        .items
        .iter()
        .filter(|i| !i.preserve_source_files)
        .map(|i| i.id.as_str())
        .collect();
    (
        DeletePolicy {
            preserve: approved.is_empty(),
            all: batch.policy[0],
            new: batch.policy[1],
        },
        Some(approved),
    )
}

#[cfg(test)]
fn delete_items(
    items: &[SnapshotIconItem],
    managed_dir: &Path,
    remove_cache: impl Fn(&SnapshotIconItem) -> Result<(), String>,
    policy: impl FnOnce() -> DeletePolicy,
    recycle: impl FnOnce(&[PathBuf]) -> Result<(), String>,
) -> (Vec<SourceResult>, Result<(), String>) {
    delete_items_filtered(
        items,
        managed_dir,
        remove_cache,
        || (policy(), None),
        recycle,
    )
}

// Cleanup and recycling precede the snapshot commit. Keep the outcomes even
// if cleanup stops halfway or the snapshot cannot be replaced.
fn delete_items_filtered<'a>(
    items: &[SnapshotIconItem],
    managed_dir: &Path,
    remove_cache: impl Fn(&SnapshotIconItem) -> Result<(), String>,
    policy: impl FnOnce() -> SourcePolicy<'a>,
    recycle: impl FnOnce(&[PathBuf]) -> Result<(), String>,
) -> (Vec<SourceResult>, Result<(), String>) {
    let mut outcomes = vec![SourceResult::Kept; items.len()];
    let result = (|| {
        for (item, outcome) in items.iter().zip(&mut outcomes) {
            let path = Path::new(&item.path);
            if path.parent() == Some(managed_dir) && path.is_file() {
                std::fs::remove_file(path).map_err(|error| {
                    format!("Failed to remove managed icon entry {:?}: {}", path, error)
                })?;
                *outcome = SourceResult::ManagedRemoved;
            }
            remove_cache(item)?;
        }
        recycle_sources(items, managed_dir, policy(), &mut outcomes, recycle);
        Ok(())
    })();
    (outcomes, result)
}

fn path_present(path: &Path) -> Option<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Some(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(false),
        Err(_) => None,
    }
}

fn recycle_sources(
    items: &[SnapshotIconItem],
    managed_dir: &Path,
    (policy, approved): SourcePolicy<'_>,
    outcomes: &mut [SourceResult],
    recycle: impl FnOnce(&[PathBuf]) -> Result<(), String>,
) {
    let mut paths = Vec::new();
    let mut attempts = Vec::new();
    for (index, item) in items.iter().enumerate() {
        if approved
            .as_ref()
            .is_some_and(|ids| !ids.contains(item.id.as_str()))
            || policy.preserve
            || !(policy.all || (policy.new && item.origin == "new"))
        {
            continue;
        }
        let path = Path::new(&item.path);
        if item.path.is_empty()
            || path.parent() == Some(managed_dir)
            || is_web_url(&item.target_path)
            || is_special_shell_path(&item.path)
            || is_uwp_shell_path(&item.path)
        {
            if outcomes[index] == SourceResult::Kept {
                outcomes[index] = SourceResult::Skipped;
            }
            continue;
        }
        attempts.push((index, path_present(path)));
        paths.push(path.to_path_buf());
    }
    if paths.is_empty() {
        return;
    }
    let result = recycle(&paths);
    // The shell reports one status for the batch. A missing source after an
    // aborted operation does not prove that it reached the Recycle Bin.
    for ((index, before), path) in attempts.into_iter().zip(paths) {
        outcomes[index] = match (before, path_present(&path)) {
            (Some(false), _) => SourceResult::Missing,
            (Some(true), Some(false)) if result.is_ok() => SourceResult::Recycled,
            (_, Some(true)) => SourceResult::RecycleFailed,
            _ => SourceResult::Unconfirmed,
        };
    }
}

/// 读取「删除图标时同时删除源文件」设置开关（对全部图标生效）；默认关闭。
fn read_delete_source_setting(app_handle: &tauri::AppHandle) -> bool {
    crate::storage_profile::settings_store(app_handle)
        .ok()
        .and_then(|store| {
            store
                .get(DELETE_SOURCE_SETTING_KEY)
                .and_then(|value| value.as_bool())
        })
        .unwrap_or(false)
}

/// 读取「新建创建的图标删除时同时删除源文件」设置开关；默认关闭。
fn read_delete_new_file_source_setting(app_handle: &tauri::AppHandle) -> bool {
    crate::storage_profile::settings_store(app_handle)
        .ok()
        .and_then(|store| {
            store
                .get(DELETE_NEW_FILE_SOURCE_SETTING_KEY)
                .and_then(|value| value.as_bool())
        })
        .unwrap_or(false)
}

/// 通过 SHFileOperationW 把文件/目录移入回收站（FOF_ALLOWUNDO），与资源管理
/// 器删除行为一致。
fn delete_paths_to_recycle_bin(paths: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    if paths.is_empty() {
        return Ok(());
    }

    let mut from: Vec<u16> = Vec::new();
    for path in paths {
        from.extend(path.as_os_str().encode_wide());
        from.push(0);
    }
    from.push(0); // pFrom 以双空字符结尾

    let mut operation = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR::from_raw(from.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
        fAnyOperationsAborted: Default::default(),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };
    let code = unsafe { SHFileOperationW(&mut operation) };
    if code != 0 || operation.fAnyOperationsAborted.as_bool() {
        return Err(format!("回收站删除失败（代码 {code}）"));
    }
    Ok(())
}

pub(in crate::icons) fn hide_icons_windows(
    app_handle: &tauri::AppHandle,
    targets: &[IconMutationTarget],
) -> Result<usize, String> {
    if targets.is_empty() {
        return Ok(0);
    }

    let id_set = targets
        .iter()
        .map(|target| target.id.clone())
        .collect::<HashSet<_>>();
    set_icons_hidden_state_in_snapshot_windows(app_handle, IconSource::Library, &id_set, true)
}

pub(in crate::icons) fn unhide_icons_windows(
    app_handle: &tauri::AppHandle,
    targets: &[IconMutationTarget],
) -> Result<usize, String> {
    if targets.is_empty() {
        return Ok(0);
    }

    let id_set = targets
        .iter()
        .map(|target| target.id.clone())
        .collect::<HashSet<_>>();
    set_icons_hidden_state_in_snapshot_windows(app_handle, IconSource::Library, &id_set, false)
}

pub(in crate::icons) fn delete_icons_windows(
    app_handle: &tauri::AppHandle,
    targets: &[IconMutationTarget],
    preserve_source_files: bool,
    grant: &EditAccess<'_>,
    guard: Guard,
) -> Result<usize, String> {
    if matches!(guard, Guard::Managed(_) | Guard::Rollback(..))
        && (targets.len() != 1 || grant.hidden() || !preserve_source_files)
    {
        return Err("entry-conflict".into());
    }
    if targets.is_empty() {
        return Ok(0);
    }

    let id_set = targets
        .iter()
        .map(|target| target.id.clone())
        .collect::<HashSet<_>>();
    let _library = lock_icon_library_for_edit()?;
    let write = || {
        delete_icons_in_snapshot_windows(app_handle, &id_set, preserve_source_files, grant, &guard)
    };
    match &guard {
        Guard::Rollback(_, hashes) => rollback::run(
            &delta::managed_base(app_handle),
            &targets[0].id,
            hashes,
            write,
        ),
        _ => write(),
    }
}
