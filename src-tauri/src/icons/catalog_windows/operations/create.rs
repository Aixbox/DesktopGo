use std::path::{Path, PathBuf};

use crate::imported_files;

use crate::icons::models::{
    CreateIconEntryInput, IconSnapshot, ImportDroppedPathsResult, SnapshotIconItem,
};

use super::super::image::{build_custom_icon_path, build_data_icon_path};
use super::super::item::{
    build_scanned_item_from_path, build_snapshot_item, scan_managed_shortcut,
    set_automatic_target_icon_cache,
};
use super::super::operation_log::{record, record_imports, Action, Record};
use super::super::source::IconSource;
use super::super::storage::{
    load_icon_library_snapshot, lock_icon_library_for_edit, max_snapshot_display_order,
    remove_cached_icon_file, write_icon_snapshot,
};
use super::entry::{create_managed_shortcut, has_duplicate_entry, NormalizedIconEntry};
use super::import::icon_entry_dir_windows;

pub(in crate::icons) fn create_icon_entry_windows(
    app_handle: &tauri::AppHandle,
    input: CreateIconEntryInput,
    expected: Option<&str>,
    receipt: &mut Option<(String, String, String)>,
) -> Result<ImportDroppedPathsResult, imported_files::ImportError> {
    let _guard = lock_icon_library_for_edit()?;
    let snapshot = match expected {
        Some(token) => super::delta::guarded_snapshot(app_handle, None, token)?,
        None => load_icon_library_snapshot(app_handle)?,
    };
    let mut entry = NormalizedIconEntry::from_create(&input)?;
    let moving =
        input.move_source_file && !entry.writes_direct_snapshot() && entry.origin == "import";
    let duplicate = if moving {
        // Moving imports a specific filesystem entry. Separate shortcuts may launch
        // the same target, including ones already copied into the icon library.
        snapshot_references_source(&snapshot, &entry.source_path)?
    } else {
        has_duplicate_entry(&snapshot, None, &entry)
    };
    if duplicate {
        return Ok(ImportDroppedPathsResult {
            imported_count: 0,
            duplicate_count: 1,
            invalid_count: 0,
        });
    }

    let moved = if moving {
        // Resolve metadata paths while the original paths are still available.
        let original =
            std::fs::canonicalize(&entry.source_path).map_err(|error| error.to_string())?;
        let working_directory = relative_metadata_path(&entry.working_directory, &original);
        let custom_icon = relative_metadata_path(&entry.custom_icon_path, &original);
        let destination = imported_files::move_source(
            app_handle,
            &entry.source_path,
            Path::new(&input.source_move_destination),
            input.source_move_confirmed,
            &input.source_move_confirmation_reason,
        )?;
        if let Some(path) = working_directory {
            entry.working_directory = imported_files::display_path(&destination.join(path));
        }
        if let Some(path) = custom_icon {
            entry.custom_icon_path = imported_files::display_path(&destination.join(path));
        }
        entry.source_path = destination.clone();
        Some((original, destination))
    } else {
        None
    };

    let mut destination_path = None;
    let mut created_icon = None;
    let result = (|| {
        if moving {
            entry.scanned_item = build_scanned_item_from_path(&entry.source_path)
                .ok_or_else(|| "Could not read moved source".to_string())?;
        }
        destination_path = create_destination(app_handle, &entry, moving)?;
        write_created_entry(
            app_handle,
            entry,
            destination_path.as_deref(),
            moved.as_ref(),
            CreateOutput {
                created_icon: &mut created_icon,
                receipt: expected.map(|_| receipt),
                verified: expected.map(|_| snapshot),
            },
        )
    })();
    if let Err(error) = result {
        remove_destination(destination_path.as_deref());
        if let Some(icon) = created_icon {
            let _ = remove_cached_icon_file(app_handle, &icon);
        }
        return Err(rollback_moved_source(error, moved).into());
    }
    if let Some((original, destination)) = moved {
        imported_files::notify_source_moved(&original, &destination);
    }
    Ok(ImportDroppedPathsResult {
        imported_count: 1,
        duplicate_count: 0,
        invalid_count: 0,
    })
}

/// 单个批量条目的创建结果：要么产出可写入快照的条目，要么被判定为重复/无效。
/// `SnapshotIconItem` 体积较大，装箱避免枚举整体膨胀。
enum BatchEntryOutcome {
    Imported {
        item: Box<SnapshotIconItem>,
        destination_path: Option<PathBuf>,
        icon: String,
    },
    Duplicate,
    Invalid,
}

fn pasted_entry(
    snapshot: &IconSnapshot,
    target_path: String,
) -> Result<NormalizedIconEntry, BatchEntryOutcome> {
    let input = paste_input(target_path).ok_or(BatchEntryOutcome::Invalid)?;
    let entry = NormalizedIconEntry::from_create(&input).map_err(|_| BatchEntryOutcome::Invalid)?;
    let scanned = &entry.scanned_item;
    if scanned.item_type == "shortcut"
        && (scanned.target_path.is_empty()
            || super::super::view::invalid_target(&scanned.target_path).is_some())
    {
        return Err(BatchEntryOutcome::Invalid);
    }
    // A wrapped .url stores its file path, while scanning the original returns
    // its URL. A copied managed shortcut can also have custom launch options.
    if snapshot.icons.iter().any(|item| {
        item.path.eq_ignore_ascii_case(&scanned.path)
            || item.target_path.eq_ignore_ascii_case(&scanned.path)
    }) {
        return Err(BatchEntryOutcome::Duplicate);
    }
    Ok(entry)
}

/// 为批量导入准备单个条目：创建托管快捷方式并生成快照数据。
/// 失败时自行清理已产生的中间文件，调用方只需按结果计数。
fn prepare_batch_entry(
    app_handle: &tauri::AppHandle,
    entry_dir: &Path,
    snapshot: &IconSnapshot,
    display_order: u64,
    entry: NormalizedIconEntry,
) -> BatchEntryOutcome {
    if has_duplicate_entry(snapshot, None, &entry) {
        return BatchEntryOutcome::Duplicate;
    }

    let destination_path = if entry.writes_direct_snapshot() {
        None
    } else {
        match create_managed_shortcut(entry_dir, &entry) {
            Ok(path) => Some(path),
            Err(_) => return BatchEntryOutcome::Invalid,
        }
    };

    let created_scan = match destination_path.as_deref() {
        Some(path) => match scan_managed_shortcut(path) {
            Some(scan) => scan,
            None => {
                remove_destination(destination_path.as_deref());
                return BatchEntryOutcome::Invalid;
            }
        },
        None => entry.scanned_item.clone(),
    };
    let Ok(mut item) = build_snapshot_item(
        app_handle,
        &created_scan,
        IconSource::Library,
        display_order,
    ) else {
        remove_destination(destination_path.as_deref());
        return BatchEntryOutcome::Invalid;
    };

    let icon_before_apply = item.icon.clone();
    item.origin = entry.origin.clone();
    entry.record_drag_out_source(&mut item);
    entry.apply_metadata(&mut item);
    if apply_explicit_icon(app_handle, &entry, &mut item).is_err() {
        let _ = remove_cached_icon_file(app_handle, &icon_before_apply);
        remove_destination(destination_path.as_deref());
        return BatchEntryOutcome::Invalid;
    }
    set_automatic_target_icon_cache(&mut item, entry_uses_automatic_target_icon(&entry));
    BatchEntryOutcome::Imported {
        icon: item.icon.clone(),
        item: Box::new(item),
        destination_path,
    }
}

fn paste_input(target_path: String) -> Option<CreateIconEntryInput> {
    let path = Path::new(&target_path);
    imported_files::validate_local_path(path).ok()?;
    let metadata = path.metadata().ok()?;
    let name = if metadata.is_dir() {
        path.file_name()?
    } else if metadata.is_file() {
        path.file_stem()?
    } else {
        return None;
    };
    // Paste always uses the copy-only batch importer, even for cut files and
    // when the separate move-on-drop preference is enabled.
    Some(CreateIconEntryInput {
        display_name: name.to_str()?.to_owned(),
        target_path,
        ..Default::default()
    })
}

pub(crate) fn import_pasted_files(
    app_handle: &tauri::AppHandle,
    paths: Vec<String>,
) -> Result<ImportDroppedPathsResult, String> {
    create_batch(app_handle, paths, pasted_entry)
}

pub(in crate::icons) fn create_icon_entries_windows(
    app_handle: &tauri::AppHandle,
    inputs: Vec<CreateIconEntryInput>,
) -> Result<ImportDroppedPathsResult, String> {
    create_batch(app_handle, inputs, |_, input| {
        NormalizedIconEntry::from_create(&input).map_err(|_| BatchEntryOutcome::Invalid)
    })
}

/// 批量创建图标条目。「快捷导入」一次导入几十上百个应用，不能像拖入导入那样
/// 逐条 load/write 快照 —— 那是 O(n²) 的文件读写。这里整体加载一次快照，
/// 循环创建条目，最后写回一次；单个条目失败只计数，不中断整批。
fn create_batch<T>(
    app_handle: &tauri::AppHandle,
    inputs: Vec<T>,
    prepare: fn(&IconSnapshot, T) -> Result<NormalizedIconEntry, BatchEntryOutcome>,
) -> Result<ImportDroppedPathsResult, String> {
    let mut result = ImportDroppedPathsResult {
        imported_count: 0,
        duplicate_count: 0,
        invalid_count: 0,
    };
    if inputs.is_empty() {
        return Ok(result);
    }

    let _guard = lock_icon_library_for_edit()?;
    let entry_dir = icon_entry_dir_windows(app_handle)?;
    let mut snapshot = load_icon_library_snapshot(app_handle)?;
    let mut next_display_order = max_snapshot_display_order(&snapshot);
    // 成功创建的条目：(托管快捷方式路径, 图标缓存文件)。最终写回失败时整体回滚。
    let mut created_entries: Vec<(Option<PathBuf>, String)> = Vec::new();

    for input in inputs {
        let display_order = next_display_order.saturating_add(1);
        let outcome = match prepare(&snapshot, input) {
            Ok(entry) => {
                prepare_batch_entry(app_handle, &entry_dir, &snapshot, display_order, entry)
            }
            Err(reason) => reason,
        };
        match outcome {
            BatchEntryOutcome::Duplicate => {
                result.duplicate_count = result.duplicate_count.saturating_add(1);
            }
            BatchEntryOutcome::Invalid => {
                result.invalid_count = result.invalid_count.saturating_add(1);
            }
            BatchEntryOutcome::Imported {
                item,
                destination_path,
                icon,
            } => {
                created_entries.push((destination_path, icon));
                snapshot.icons.push(*item);
                next_display_order = display_order;
                result.imported_count = result.imported_count.saturating_add(1);
            }
        }
    }

    if result.imported_count == 0 {
        return Ok(result);
    }
    if let Err(error) = write_icon_snapshot(app_handle, IconSource::Library, &snapshot) {
        for (destination_path, icon) in created_entries {
            let _ = remove_cached_icon_file(app_handle, &icon);
            remove_destination(destination_path.as_deref());
        }
        return Err(error);
    }
    record_imports(app_handle, &snapshot.icons, result.imported_count);
    Ok(result)
}

fn snapshot_references_source(snapshot: &IconSnapshot, source: &Path) -> Result<bool, String> {
    let source = std::fs::canonicalize(source).map_err(|error| error.to_string())?;
    let identity = same_file::Handle::from_path(&source).map_err(|error| error.to_string())?;
    for item in &snapshot.icons {
        for candidate in [
            &item.path,
            &item.target_path,
            &item.working_directory,
            &item.custom_icon_path,
        ] {
            let candidate = Path::new(candidate);
            if !candidate.is_absolute() {
                continue;
            }
            let candidate = match std::fs::canonicalize(candidate) {
                Ok(path) => path,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    return Err(format!(
                        "Could not verify a library file reference: {error}"
                    ));
                }
            };
            if imported_files::relative_to(&candidate, &source).is_some()
                || same_file::Handle::from_path(candidate).map_err(|error| error.to_string())?
                    == identity
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn relative_metadata_path(value: &str, source: &Path) -> Option<PathBuf> {
    if value.is_empty() {
        return None;
    }
    let path = std::fs::canonicalize(value).ok()?;
    imported_files::relative_to(&path, source)
}

fn create_destination(
    app_handle: &tauri::AppHandle,
    entry: &NormalizedIconEntry,
    moving: bool,
) -> Result<Option<PathBuf>, String> {
    // Use the moved shortcut directly if its original launch options can be kept.
    // The existing managed shortcut path applies any overrides to a copy.
    let use_moved_shortcut = moving
        && entry.scanned_item.item_type == "shortcut"
        && entry.launch_arguments.is_empty()
        && entry.working_directory.is_empty();
    if entry.writes_direct_snapshot() || use_moved_shortcut {
        Ok(None)
    } else {
        let entry_dir = icon_entry_dir_windows(app_handle)?;
        create_managed_shortcut(&entry_dir, entry).map(Some)
    }
}

fn rollback_moved_source(error: String, moved: Option<(PathBuf, PathBuf)>) -> String {
    let Some((original, destination)) = moved else {
        return error;
    };
    match imported_files::move_without_replacing(&destination, &original) {
        Ok(()) => format!(
            "{error}. The source was restored to {}.",
            imported_files::display_path(&original)
        ),
        Err(recovery) => format!("{error}. The source could not be restored: {recovery}"),
    }
}

struct CreateOutput<'a> {
    created_icon: &'a mut Option<String>,
    receipt: Option<&'a mut Option<(String, String, String)>>,
    verified: Option<IconSnapshot>,
}

fn write_created_entry(
    app_handle: &tauri::AppHandle,
    entry: NormalizedIconEntry,
    destination_path: Option<&Path>,
    moved: Option<&(PathBuf, PathBuf)>,
    output: CreateOutput<'_>,
) -> Result<(), String> {
    let CreateOutput {
        created_icon,
        receipt,
        verified,
    } = output;
    let created_scan = match destination_path {
        Some(path) => scan_managed_shortcut(path)
            .ok_or_else(|| "Created icon entry could not be read".to_string())?,
        None => entry.scanned_item.clone(),
    };
    let mut snapshot = match verified {
        Some(snapshot) => snapshot,
        None => load_icon_library_snapshot(app_handle)?,
    };
    let display_order = max_snapshot_display_order(&snapshot).saturating_add(1);
    let mut item = build_snapshot_item(
        app_handle,
        &created_scan,
        IconSource::Library,
        display_order,
    )?;
    created_icon.replace(item.icon.clone());
    item.origin = entry.origin.clone();
    entry.record_drag_out_source(&mut item);
    entry.apply_metadata(&mut item);
    apply_explicit_icon(app_handle, &entry, &mut item)?;
    created_icon.replace(item.icon.clone());
    set_automatic_target_icon_cache(&mut item, entry_uses_automatic_target_icon(&entry));
    // New files have already been logged by create_new_file.
    let event = match moved {
        Some((from, to)) => Some(Record::for_icon(&item, Action::MoveIn).with_paths(from, to)),
        None if entry.origin == "new" => None,
        None => Some(Record::for_icon(&item, Action::Import)),
    };
    snapshot.icons.push(item);
    if let Some(output) = receipt {
        let item = snapshot.icons.last().ok_or("entry-conflict")?;
        *output = Some((
            item.id.clone(),
            super::delta::fingerprint(item)?,
            super::delta::library_version(&snapshot)?,
        ));
    }
    write_icon_snapshot(app_handle, IconSource::Library, &snapshot)?;
    if let Some(event) = event {
        record(app_handle, vec![event], &snapshot.icons);
    }
    Ok(())
}

fn entry_uses_automatic_target_icon(entry: &NormalizedIconEntry) -> bool {
    entry.icon_source == "target"
        && entry.generated_icon_base64.is_empty()
        && !entry.writes_direct_snapshot()
}

fn apply_explicit_icon(
    app_handle: &tauri::AppHandle,
    entry: &NormalizedIconEntry,
    item: &mut SnapshotIconItem,
) -> Result<(), String> {
    let data = if entry.icon_source == "text" {
        if entry.generated_icon_base64.is_empty() {
            return Err("Generated text icon is required".to_string());
        }
        Some(entry.generated_icon_base64.as_str())
    } else if entry.icon_source == "custom" && entry.generated_icon_base64.is_empty() {
        item.icon = build_custom_icon_path(
            app_handle,
            &entry.custom_icon_path,
            &item.id,
            IconSource::Library,
        )?;
        None
    } else if !entry.generated_icon_base64.is_empty() {
        Some(entry.generated_icon_base64.as_str())
    } else if entry.is_web && !entry.website_icon_base64.is_empty() {
        Some(entry.website_icon_base64.as_str())
    } else {
        None
    };
    if let Some(data) = data {
        item.icon = build_data_icon_path(app_handle, data, &item.id, IconSource::Library)?;
    }
    Ok(())
}

fn remove_destination(path: Option<&Path>) {
    if let Some(path) = path {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imported_files::tests::TestDirectory;
    use std::fs;

    #[test]
    fn paste_preserves_source_paths_and_dotted_folder_names_and_skips_missing_files() {
        let temp = TestDirectory::new("paste-entries");
        let folder = temp.0.join("资料.2026");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("笔记.txt");
        fs::write(&file, b"original").unwrap();
        let paths = [file.clone(), folder.clone(), temp.0.join("missing")];
        let entries: Vec<_> = paths
            .iter()
            .filter_map(|path| paste_input(path.to_str().unwrap().into()))
            .collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].display_name, "笔记");
        assert_eq!(entries[1].display_name, "资料.2026");
        for (entry, path) in entries.iter().zip(&paths) {
            assert_eq!(entry.target_path, path.to_str().unwrap());
            assert!(!entry.move_source_file);
            assert!(entry.source_move_destination.is_empty());
        }
        assert!(paste_input("shell:AppsFolder".into()).is_none());
        assert!(paste_input("https://example.com".into()).is_none());
        assert_eq!(fs::read(file).unwrap(), b"original");
    }

    #[test]
    fn paste_detects_managed_url_duplicates_and_broken_shortcuts() {
        let temp = TestDirectory::new("paste-links");
        let url = temp.0.join("site.url");
        fs::write(&url, "[InternetShortcut]\r\nURL=https://example.com/\r\n").unwrap();
        let snapshot = IconSnapshot {
            version: 1,
            icons: vec![serde_json::from_value(serde_json::json!({
                "id": "existing", "key": "key", "name": "site", "item_type": "shortcut",
                "path": temp.0.join("managed.lnk"), "target_path": url
            }))
            .unwrap()],
        };
        let check = |path: &Path| pasted_entry(&snapshot, path.to_str().unwrap().into());
        assert!(matches!(check(&url), Err(BatchEntryOutcome::Duplicate)));
        let target = temp.0.join("note.txt");
        let link = temp.0.join("note.lnk");
        fs::write(&target, b"test").unwrap();
        crate::icons::create_shortcut_for_drag_out_test(&link, &target).unwrap();
        assert!(check(&link).is_ok());
        fs::remove_file(target).unwrap();
        assert!(matches!(check(&link), Err(BatchEntryOutcome::Invalid)));
    }

    #[test]
    fn moved_shortcuts_can_share_launch_identity_but_not_a_referenced_physical_file() {
        let fixture = TestDirectory::new("move-entry-source-identity");
        let library = fixture.0.join("library");
        fs::create_dir(&library).unwrap();
        let source = fixture.0.join("game.url");
        let copied_entry = library.join("game.url");
        let url = "https://example.com/";
        fs::write(&source, format!("[InternetShortcut]\r\nURL={url}\r\n")).unwrap();
        fs::copy(&source, &copied_entry).unwrap();
        let input: CreateIconEntryInput = serde_json::from_value(serde_json::json!({
            "displayName": "Game", "targetPath": source
        }))
        .unwrap();
        let entry = NormalizedIconEntry::from_create(&input).unwrap();
        let item = serde_json::from_value(serde_json::json!({
            "id": "existing", "key": "existing", "name": "Game",
            "path": copied_entry, "target_path": url, "item_type": "shortcut"
        }))
        .unwrap();
        let mut snapshot = IconSnapshot {
            version: 1,
            icons: vec![item],
        };
        assert!(has_duplicate_entry(&snapshot, None, &entry));
        assert!(!snapshot_references_source(&snapshot, &source).unwrap());

        let alias = fixture.0.join("hard-link.url");
        fs::hard_link(&source, &alias).unwrap();
        snapshot.icons[0].path = alias.to_string_lossy().into_owned();
        assert!(snapshot_references_source(&snapshot, &source).unwrap());
        snapshot.icons[0].path = copied_entry.to_string_lossy().into_owned();
        snapshot.icons[0].target_path = source.to_string_lossy().into_owned();
        assert!(snapshot_references_source(&snapshot, &source).unwrap());
    }
}
