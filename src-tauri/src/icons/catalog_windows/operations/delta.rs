use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    sync::Mutex,
    time::SystemTime,
};

use super::super::{
    source::IconSource,
    storage::{library_generation, lock_icon_library, snapshot_base_dir, snapshot_file_path},
    view::snapshot_to_ordered_desktop_icons,
};
use super::query::load_icon_library_query_snapshot;
use crate::icons::models::{DesktopIcon, IconLibraryDelta, IconSnapshot};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) fn fingerprint(value: &impl serde::Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn versions(snapshot: &IconSnapshot) -> Result<BTreeMap<String, String>, String> {
    let mut rows = BTreeMap::new();
    for item in snapshot.icons.iter().filter(|row| !row.hidden) {
        if item.id.is_empty() || rows.insert(item.id.clone(), fingerprint(item)?).is_some() {
            return Err("entry-conflict".into());
        }
    }
    rows.insert(String::new(), fingerprint(&rows)?);
    Ok(rows)
}

fn verify(snapshot: &IconSnapshot, id: Option<&str>, expected: &str) -> Result<(), String> {
    let matched = match id {
        None => versions(snapshot)?.get("").is_some_and(|v| v == expected),
        Some(key) => {
            let mut rows = snapshot.icons.iter().filter(|row| row.id == key);
            let row = rows.next().ok_or("entry-conflict")?;
            !key.is_empty() && rows.next().is_none() && !row.hidden && fingerprint(row)? == expected
        }
    };
    matched.then_some(()).ok_or_else(|| "entry-conflict".into())
}

// Under the caller's edit lock. Do not use the migrating reader: it may replace
// the snapshot and delete obsolete cache files even on a rejected request.
pub(super) fn guarded_snapshot(
    app: &tauri::AppHandle,
    id: Option<&str>,
    expected: &str,
) -> Result<IconSnapshot, String> {
    let path = snapshot_file_path(app, IconSource::Library)?;
    read_guarded(&path, id, expected)
}

fn read_guarded(
    path: &std::path::Path,
    id: Option<&str>,
    expected: &str,
) -> Result<IconSnapshot, String> {
    let snapshot = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or("entry-conflict")?;
    verify(&snapshot, id, expected)?;
    Ok(snapshot)
}

#[derive(PartialEq)]
struct Stamp {
    generation: u64,
    modified: SystemTime,
    bytes: u64,
    side: u32,
}

fn stamp(app: &tauri::AppHandle, side: u32) -> Option<Stamp> {
    let file = snapshot_file_path(app, IconSource::Library)
        .ok()?
        .metadata()
        .ok()?;
    Some(Stamp {
        generation: library_generation(),
        modified: file.modified().ok()?,
        bytes: file.len(),
        side,
    })
}

// Keep only fingerprints, not another copy of the catalog. An older WebView
// can always recover with a full metadata response if it missed a revision.
struct Index {
    revision: String,
    stamp: Option<Stamp>,
    rows: HashMap<String, u64>,
}

static LAST: Mutex<Option<Index>> = Mutex::new(None);

impl Index {
    fn unchanged(&self, current: Option<Stamp>) -> bool {
        current.is_some() && self.stamp == current
    }
}

fn diff(
    previous: Option<&Index>,
    stamp: Option<Stamp>,
    icons: Vec<DesktopIcon>,
) -> (Index, IconLibraryDelta) {
    let mut rows = HashMap::with_capacity(icons.len());
    let mut order = Vec::with_capacity(icons.len());
    let mut changed = Vec::new();
    for icon in icons {
        let mut hasher = DefaultHasher::new();
        icon.hash(&mut hasher);
        let hash = hasher.finish();
        rows.insert(icon.id.clone(), hash);
        order.push(icon.id.clone());
        if previous.and_then(|index| index.rows.get(&icon.id)) != Some(&hash) {
            changed.push(icon);
        }
    }
    let revision = uuid::Uuid::new_v4().to_string();
    (
        Index {
            revision: revision.clone(),
            stamp,
            rows,
        },
        IconLibraryDelta {
            managed_versions: None,
            revision,
            order,
            changed,
        },
    )
}

pub(in crate::icons) fn icon_delta(
    app: &tauri::AppHandle,
    side: u32,
    revision: Option<&str>,
    only_if_changed: Option<bool>,
    managed_versions: bool,
) -> Result<Option<IconLibraryDelta>, String> {
    let _library = lock_icon_library()?;
    let mut last = LAST.lock().map_err(|error| error.to_string())?;
    let previous = last
        .as_ref()
        .filter(|index| Some(index.revision.as_str()) == revision);
    if only_if_changed == Some(true)
        && previous.is_some_and(|index| index.unchanged(stamp(app, side)))
    {
        return Ok(None);
    }
    let snapshot = if managed_versions {
        // A preview must not refresh icon caches or migrate an uninitialized library.
        let path = snapshot_file_path(app, IconSource::Library)?;
        let bytes = std::fs::read(path).map_err(|_| "entry-conflict")?;
        serde_json::from_slice(&bytes).map_err(|_| "entry-conflict")?
    } else {
        load_icon_library_query_snapshot(app)?
    };
    let icons = snapshot_to_ordered_desktop_icons(&snapshot_base_dir(app)?, &snapshot, side)
        .into_iter()
        .map(|(_, icon)| icon)
        .collect();
    let (next, mut delta) = diff(previous, stamp(app, side), icons);
    if managed_versions && only_if_changed.is_none() && revision.is_none() {
        delta.managed_versions = versions(&snapshot).ok();
    }
    // A one-off full query (for example an AI preview in Settings) must not
    // evict the main window's revision. The next refresh can still resync.
    if only_if_changed.is_some() {
        *last = Some(next);
    }
    Ok(Some(delta))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guards_track_ui_changes_not_queries_and_exclude_hidden_entries() {
        let mut snapshot: IconSnapshot = serde_json::from_str(r#"{"version":1,"icons":[{"id":"a","key":"a","name":"A","path":"a","target_path":"a","item_type":"website","hidden":false}]}"#).unwrap();
        let first = versions(&snapshot).unwrap();
        assert_eq!(versions(&snapshot).unwrap(), first);
        assert!(verify(&snapshot, Some("a"), &first["a"]).is_ok());
        assert!(verify(&snapshot, None, &first[""]).is_ok());
        for bad in ["", "invalid", &first[""]] {
            assert!(verify(&snapshot, Some("a"), bad).is_err());
        }
        snapshot.icons[0].name = "UI".into();
        let directory = crate::imported_files::tests::TestDirectory::new("stale-entry");
        let path = directory.0.join("library.json");
        let bytes = serde_json::to_vec(&snapshot).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        for (id, token) in [(None, &first[""]), (Some("a"), &first["a"])] {
            assert!(read_guarded(&path, id, token).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
        }
        assert!(verify(&snapshot, None, &first[""]).is_err());
        assert!(verify(&snapshot, Some("a"), &first["a"]).is_err());
        snapshot.icons[0].hidden = true;
        assert!(!versions(&snapshot).unwrap().contains_key("a"));
        assert!(verify(
            &snapshot,
            Some("a"),
            &fingerprint(&snapshot.icons[0]).unwrap()
        )
        .is_err());
    }

    fn icon(id: &str) -> DesktopIcon {
        DesktopIcon {
            id: id.to_owned(),
            name: id.to_owned(),
            path: String::new(),
            shell_path: String::new(),
            target_path: String::new(),
            drag_out_kind: None,
            is_direct_shortcut: false,
            launch_arguments: String::new(),
            working_directory: String::new(),
            custom_icon_path: String::new(),
            icon_base64: format!("http://dgoicon.localhost/128/{id}"),
            icon_source: String::new(),
            icon_color: String::new(),
            icon_text: String::new(),
            icon_text_color: String::new(),
            item_type: "shortcut".into(),
            origin: "import".into(),
        }
    }

    #[test]
    fn small_edits_send_only_changed_rows_and_an_authoritative_order() {
        let stamp = |side| {
            Some(Stamp {
                generation: 1,
                modified: SystemTime::UNIX_EPOCH,
                bytes: 12,
                side,
            })
        };
        let (before, full) = diff(None, stamp(128), vec![icon("a"), icon("b"), icon("c")]);
        assert_eq!(full.changed.len(), 3);
        assert!(before.unchanged(stamp(128)));
        let rewritten = Stamp {
            generation: 2,
            ..stamp(128).unwrap()
        };
        assert!(!before.unchanged(Some(rewritten)));
        assert!(!before.unchanged(stamp(192)));
        assert!(!before.unchanged(None));
        let mut edited = icon("a");
        edited.name = "new name".into();
        let (_, delta) = diff(Some(&before), None, vec![icon("c"), edited, icon("d")]);
        assert_eq!(delta.order, ["c", "a", "d"]);
        assert_eq!(
            delta
                .changed
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "d"]
        );
    }
}
