use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use crate::icons::models::{IconSnapshot, LegacySnapshotIconPaths};

use super::source::{IconSource, ICON_SNAPSHOT_VERSION};

static ICON_LIBRARY_LOCK: Mutex<()> = Mutex::new(());
static LIBRARY_GENERATION: AtomicU64 = AtomicU64::new(0);

// Equal-length edits can share a file timestamp on coarse-grained volumes.
pub(super) fn library_generation() -> u64 {
    LIBRARY_GENERATION.load(Ordering::Relaxed)
}

pub(crate) fn library_busy() -> bool {
    ICON_LIBRARY_LOCK.try_lock().is_err()
}

pub(super) fn lock_icon_library() -> Result<MutexGuard<'static, ()>, String> {
    ICON_LIBRARY_LOCK.lock().map_err(|error| error.to_string())
}

pub(crate) fn lock_icon_library_for_edit() -> Result<MutexGuard<'static, ()>, String> {
    let guard = lock_icon_library()?;
    if crate::windows_drag_out::is_active() {
        return Err("Finish dragging the file before changing the icon library".into());
    }
    Ok(guard)
}

pub(super) fn snapshot_base_dir(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::storage_profile::app_local_data_dir(app_handle)
}

pub(super) fn snapshot_file_path(
    app_handle: &tauri::AppHandle,
    source: IconSource,
) -> Result<PathBuf, String> {
    Ok(snapshot_base_dir(app_handle)?.join(source.snapshot_file_name()))
}

pub(super) fn max_snapshot_display_order(snapshot: &IconSnapshot) -> u64 {
    snapshot
        .icons
        .iter()
        .map(|item| item.display_order)
        .max()
        .unwrap_or(0)
}

fn normalize_snapshot_display_order(snapshot: &mut IconSnapshot) -> bool {
    if snapshot.icons.is_empty() {
        return false;
    }

    let mut changed = false;
    let all_zero = snapshot.icons.iter().all(|item| item.display_order == 0);
    if all_zero {
        for (index, item) in snapshot.icons.iter_mut().enumerate() {
            let next_order = (index as u64).saturating_add(1);
            if item.display_order != next_order {
                item.display_order = next_order;
                changed = true;
            }
        }
        return changed;
    }

    let mut used_orders = HashSet::new();
    let mut next_order = max_snapshot_display_order(snapshot);
    for item in &mut snapshot.icons {
        if item.display_order == 0 || !used_orders.insert(item.display_order) {
            next_order = next_order.saturating_add(1);
            item.display_order = next_order;
            changed = true;
            let _ = used_orders.insert(item.display_order);
        }
    }

    changed
}

fn best_legacy_icon_path(paths: &LegacySnapshotIconPaths) -> &str {
    [
        paths.master.as_str(),
        paths.large.as_str(),
        paths.medium.as_str(),
        paths.small.as_str(),
    ]
    .into_iter()
    .find(|path| !path.is_empty())
    .unwrap_or_default()
}

pub(super) fn is_legacy_bucket_icon_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    ["/small/", "/medium/", "/large/"]
        .iter()
        .any(|segment| normalized.contains(segment))
}

pub(super) fn migrate_snapshot_to_single_icon(snapshot: &mut IconSnapshot) -> bool {
    let mut changed = snapshot.version != ICON_SNAPSHOT_VERSION;
    snapshot.version = ICON_SNAPSHOT_VERSION;

    for item in &mut snapshot.icons {
        if item.icon.is_empty() {
            if let Some(paths) = item.legacy_icons.as_ref() {
                item.icon = best_legacy_icon_path(paths).to_string();
            }
        }
        if item.legacy_icons.take().is_some() {
            changed = true;
        }
    }

    changed
}

fn obsolete_legacy_icon_paths(snapshot: &IconSnapshot) -> HashSet<String> {
    let mut obsolete = HashSet::new();
    for item in &snapshot.icons {
        let Some(paths) = item.legacy_icons.as_ref() else {
            continue;
        };
        let retained = if item.icon.is_empty() {
            best_legacy_icon_path(paths)
        } else {
            item.icon.as_str()
        };
        for path in [&paths.master, &paths.large, &paths.medium, &paths.small] {
            if !path.is_empty() && path != retained {
                obsolete.insert(path.clone());
            }
        }
    }
    obsolete
}

// Unlike normal UI reads this must never create a profile, migrate a library,
// register previews or repair caches. Parse while locked, then probe only the
// scoped copy after releasing the library lock.
pub(super) fn audit_items(
    app: &tauri::AppHandle,
    ids: Vec<String>,
) -> Result<Vec<crate::icons::models::SnapshotIconItem>, String> {
    use crate::storage_profile::{scoped_dir, Profile};
    use tauri::Manager;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let _library = lock_icon_library()?;
    let base = scoped_dir(&app.state::<Profile>().local_root);
    read_audit_items(&base.join(IconSource::Library.snapshot_file_name()), ids)
}

fn read_audit_items(
    path: &Path,
    ids: Vec<String>,
) -> Result<Vec<crate::icons::models::SnapshotIconItem>, String> {
    const UNAVAILABLE: &str = "Icon audit unavailable";
    let mut allowed = HashSet::new();
    for id in ids {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || !allowed.insert(id)
        {
            return Err(UNAVAILABLE.into());
        }
    }
    if allowed.is_empty() {
        return Ok(Vec::new());
    }
    let bytes = std::fs::read(path).map_err(|_| UNAVAILABLE)?;
    // A legacy row with omitted visibility or launch options must not silently
    // acquire the normal migration defaults (visible, no arguments).
    #[derive(serde::Deserialize)]
    struct AuditSnapshot {
        version: u32,
        icons: Vec<serde_json::Value>,
    }
    let snapshot: AuditSnapshot = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    if snapshot.version != ICON_SNAPSHOT_VERSION {
        return Err(UNAVAILABLE.into());
    }
    let mut seen = HashSet::new();
    let mut visible = Vec::new();
    for row in snapshot.icons {
        let id = row["id"].as_str().ok_or(UNAVAILABLE)?;
        if !allowed.contains(id) {
            continue;
        }
        if !seen.insert(id.to_owned()) {
            return Err(UNAVAILABLE.into());
        }
        if row["hidden"].as_bool().ok_or(UNAVAILABLE)? {
            continue;
        }
        if !row["launch_arguments"].is_string() || !row["working_directory"].is_string() {
            return Err(UNAVAILABLE.into());
        }
        let item: crate::icons::models::SnapshotIconItem =
            serde_json::from_value(row).map_err(|_| UNAVAILABLE)?;
        if item.legacy_icons.is_some() {
            return Err(UNAVAILABLE.into());
        }
        if !item.hidden
            && item.id != "desktopgo-hidden-icons"
            && item.path != "desktopgo://hidden-icons"
        {
            visible.push(item);
        }
    }
    Ok(visible)
}

#[cfg(test)]
mod audit_tests;

pub(super) fn read_icon_snapshot(
    app_handle: &tauri::AppHandle,
    source: IconSource,
) -> Result<Option<IconSnapshot>, String> {
    let path = snapshot_file_path(app_handle, source)?;
    if !path.exists() {
        return Ok(None);
    }

    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read icon snapshot file: {}", e))?;
    let mut snapshot: IconSnapshot = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse icon snapshot JSON: {}", e))?;

    let obsolete_icon_paths = obsolete_legacy_icon_paths(&snapshot);
    let changed = normalize_snapshot_display_order(&mut snapshot)
        | migrate_snapshot_to_single_icon(&mut snapshot);

    if changed {
        write_icon_snapshot(app_handle, source, &snapshot)?;
        for rel_path in obsolete_icon_paths {
            let _ = remove_cached_icon_file(app_handle, &rel_path);
        }
    }

    Ok(Some(snapshot))
}

pub(super) fn write_icon_snapshot(
    app_handle: &tauri::AppHandle,
    source: IconSource,
    snapshot: &IconSnapshot,
) -> Result<(), String> {
    let path = snapshot_file_path(app_handle, source)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create snapshot directory: {}", e))?;
    }

    let json = serde_json::to_string_pretty(snapshot)
        .map_err(|e| format!("Failed to serialize icon snapshot: {}", e))?;
    write_snapshot_file_atomically(&path, &json)?;
    if source == IconSource::Library {
        LIBRARY_GENERATION.fetch_add(1, Ordering::Relaxed);
    }
    Ok(())
}

pub(super) fn write_snapshot_file_atomically(path: &Path, json: &str) -> Result<(), String> {
    write_snapshot_file_atomically_with_replace(path, json, |temporary_path, snapshot_path| {
        std::fs::rename(temporary_path, snapshot_path)
    })
}

fn write_snapshot_file_atomically_with_replace(
    path: &Path,
    json: &str,
    replace_file: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    let temporary_path = snapshot_temporary_path(path)?;
    let result = (|| {
        let mut temporary_file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary_path)
            .map_err(|error| format!("Failed to create temporary icon snapshot: {error}"))?;
        temporary_file
            .write_all(json.as_bytes())
            .map_err(|error| format!("Failed to write temporary icon snapshot: {error}"))?;
        temporary_file
            .sync_all()
            .map_err(|error| format!("Failed to sync temporary icon snapshot: {error}"))?;
        drop(temporary_file);

        replace_file(&temporary_path, path)
            .map_err(|error| format!("Failed to replace icon snapshot: {error}"))
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temporary_path);
    }
    result
}

fn snapshot_temporary_path(path: &Path) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Icon snapshot path has no parent directory".to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "Icon snapshot path has no file name".to_string())?
        .to_string_lossy();
    Ok(parent.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4())))
}

pub(super) fn remove_cached_icon_file(
    app_handle: &tauri::AppHandle,
    rel_path: &str,
) -> Result<(), String> {
    if rel_path.is_empty() {
        return Ok(());
    }

    let abs_path = snapshot_base_dir(app_handle)?.join(rel_path);
    if !abs_path.exists() {
        return Ok(());
    }

    std::fs::remove_file(&abs_path)
        .map_err(|e| format!("Failed to remove icon cache file {:?}: {}", abs_path, e))?;
    super::preview::remove_derivatives(&abs_path);
    Ok(())
}

pub(super) fn load_icon_library_snapshot(
    app_handle: &tauri::AppHandle,
) -> Result<IconSnapshot, String> {
    if let Some(snapshot) = read_icon_snapshot(app_handle, IconSource::Library)? {
        return Ok(snapshot);
    }

    let mut icons = Vec::new();
    for legacy_source in [IconSource::Desktop, IconSource::CustomApp] {
        if let Some(snapshot) = read_icon_snapshot(app_handle, legacy_source)? {
            icons.extend(snapshot.icons);
        }
    }
    icons.sort_by_key(|item| item.display_order);
    for (index, item) in icons.iter_mut().enumerate() {
        item.display_order = (index as u64).saturating_add(1);
    }
    let snapshot = IconSnapshot {
        version: ICON_SNAPSHOT_VERSION,
        icons,
    };
    write_icon_snapshot(app_handle, IconSource::Library, &snapshot)?;
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::{Error, ErrorKind};
    use std::path::PathBuf;

    use super::{write_snapshot_file_atomically, write_snapshot_file_atomically_with_replace};

    fn test_directory() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "desktopgo-icon-snapshot-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&path).expect("create test snapshot directory");
        path
    }

    #[test]
    fn atomically_replaces_a_snapshot_after_writing_the_temporary_file() {
        let directory = test_directory();
        let snapshot_path = directory.join("icons.json");
        fs::write(&snapshot_path, "old snapshot").expect("write original snapshot");

        write_snapshot_file_atomically(&snapshot_path, "new snapshot")
            .expect("replace snapshot atomically");

        assert_eq!(
            fs::read_to_string(&snapshot_path).expect("read replaced snapshot"),
            "new snapshot"
        );
        assert_eq!(
            fs::read_dir(&directory)
                .expect("read snapshot directory")
                .count(),
            1
        );
        fs::remove_dir_all(directory).expect("remove test snapshot directory");
    }

    #[test]
    fn keeps_the_existing_snapshot_and_removes_temp_file_when_replace_fails() {
        let directory = test_directory();
        let snapshot_path = directory.join("icons.json");
        fs::write(&snapshot_path, "old snapshot").expect("write original snapshot");

        let error =
            write_snapshot_file_atomically_with_replace(&snapshot_path, "new snapshot", |_, _| {
                Err(Error::new(
                    ErrorKind::PermissionDenied,
                    "test replacement failure",
                ))
            })
            .expect_err("replacement failure should be returned");

        assert!(error.contains("Failed to replace icon snapshot"));
        assert_eq!(
            fs::read_to_string(&snapshot_path).expect("read original snapshot"),
            "old snapshot"
        );
        assert_eq!(
            fs::read_dir(&directory)
                .expect("read snapshot directory")
                .count(),
            1
        );
        fs::remove_dir_all(directory).expect("remove test snapshot directory");
    }
}
