use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    sync::Mutex,
    time::SystemTime,
};

use super::super::{
    source::{IconSource, ICON_SNAPSHOT_VERSION},
    storage::{library_generation, lock_icon_library, snapshot_base_dir, snapshot_file_path},
    view::snapshot_to_ordered_desktop_icons,
};
use super::query::load_icon_library_query_snapshot;
use crate::icons::models::{DesktopIcon, IconLibraryDelta, IconSnapshot};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

const CONFLICT: &str = "entry-conflict";

pub(super) fn managed_base(app: &tauri::AppHandle) -> PathBuf {
    use crate::storage_profile::{scoped_dir, Profile};
    use tauri::Manager;
    scoped_dir(&app.state::<Profile>().local_root)
}

// Never let serde migration defaults grant visibility. Decode directly too so
// duplicate fields cannot be silently collapsed by serde_json::Value. A managed
// write must round-trip every field, not silently upgrade an old/future format.
pub(super) fn strict_snapshot(path: &Path) -> Result<IconSnapshot, String> {
    let bytes = std::fs::read(path).map_err(|_| CONFLICT)?;
    let snapshot: IconSnapshot = serde_json::from_slice(&bytes).map_err(|_| CONFLICT)?;
    if snapshot.version != ICON_SNAPSHOT_VERSION
        || serde_json::from_slice::<serde_json::Value>(&bytes).map_err(|_| CONFLICT)?
            != serde_json::to_value(&snapshot).map_err(|_| CONFLICT)?
    {
        return Err(CONFLICT.into());
    }
    let mut ids = HashSet::new();
    let mut orders = HashSet::new();
    for row in &snapshot.icons {
        if row.id.is_empty()
            || !ids.insert(&row.id)
            || row.display_order == 0
            || !orders.insert(row.display_order)
            || row.legacy_icons.is_some()
            || row.id == "desktopgo-hidden-icons"
            || row.path == "desktopgo://hidden-icons"
        {
            return Err(CONFLICT.into());
        }
    }
    Ok(snapshot)
}

// A6 never receives a hidden row, even for a local-only search. This is a pure
// snapshot read: no migration, shell resolution, icon cache or filesystem walk.
fn search_visibility<T>(
    path: &Path,
    run: impl FnOnce(&dyn Fn(&str) -> bool) -> Result<T, String>,
) -> Result<T, String> {
    let _lock = lock_icon_library().map_err(|_| "unavailable")?;
    let snapshot = strict_snapshot(path).map_err(|_| "unavailable")?;
    let mut blocked = HashSet::new();
    for row in snapshot.icons.iter().filter(|row| row.hidden) {
        if row.path.is_empty() && row.target_path.is_empty() {
            return Err("unavailable".into());
        }
        for raw in [
            &row.path,
            &row.target_path,
            &row.drag_out_source,
            &row.custom_icon_path,
        ] {
            if raw.is_empty()
                || raw.starts_with("https://")
                || raw.starts_with("http://")
                || raw.starts_with("shell:")
            {
                continue;
            }
            let normalized = raw.replace('/', "\\").to_uppercase();
            let value = normalized.strip_prefix(r"\\?\").unwrap_or(&normalized);
            let p = Path::new(value);
            if !p.is_absolute() || value.split('\\').any(|part| part.ends_with([' ', '.'])) {
                return Err("unavailable".into());
            }
            blocked.insert(p.to_owned());
        }
    }
    run(&|candidate| {
        !Path::new(&candidate.to_uppercase())
            .ancestors()
            .any(|p| blocked.contains(p))
    })
}

pub(crate) fn with_search_visibility<T>(
    app: &tauri::AppHandle,
    run: impl FnOnce(&dyn Fn(&str) -> bool) -> Result<T, String>,
) -> Result<T, String> {
    search_visibility(
        &managed_base(app).join(IconSource::Library.snapshot_file_name()),
        run,
    )
}

#[test]
fn assistant_search_visibility_rechecks_hidden_roots_before_open() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("library.json");
    let mut snapshot: IconSnapshot = serde_json::from_value(serde_json::json!({"version": ICON_SNAPSHOT_VERSION,"icons":[{
        "id":"a","key":"a","name":"a","display_order":1,"path":"C:/Private","target_path":"D:/Real.exe","drag_out_source":"C:/Source.lnk","item_type":"folder"
    }]})).unwrap();
    let mut opened = vec![];
    let mut open = |s: &str| {
        search_visibility(&path, |allowed| {
            if allowed(s) {
                opened.push(s.to_owned());
                Ok(())
            } else {
                Err("denied".into())
            }
        })
    };
    assert!(open(r"C:\Private").is_err());
    std::fs::write(&path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
    open(r"C:\Private").unwrap();
    snapshot.icons[0].hidden = true;
    std::fs::write(&path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
    for p in [
        r"C:\Private",
        r"c:\private\a.exe",
        r"D:\REAL.exe",
        r"C:\Source.lnk",
    ] {
        assert!(open(p).is_err());
    }
    open(r"C:\Private2\a.exe").unwrap();
    assert_eq!(opened.len(), 2);
}

#[derive(serde::Deserialize)]
#[serde(tag = "purpose", rename_all = "camelCase", deny_unknown_fields)]
enum ManagedRead {
    Baseline,
    Version { id: String },
    Edit { id: String },
    Remove { id: String },
    Check { id: String, field: String },
}

fn read_managed(base: &Path, query: ManagedRead) -> Result<IconLibraryDelta, String> {
    let snapshot = strict_snapshot(&base.join(IconSource::Library.snapshot_file_name()))?;
    let mut rows = BTreeMap::new();
    let mut changed = vec![];
    match &query {
        ManagedRead::Baseline => {
            rows.insert(String::new(), library_version(&snapshot)?);
        }
        ManagedRead::Version { id }
        | ManagedRead::Edit { id }
        | ManagedRead::Remove { id }
        | ManagedRead::Check { id, .. } => {
            if id.is_empty() {
                return Err(CONFLICT.into());
            }
            if let Some(item) = snapshot.icons.iter().find(|i| i.id == *id) {
                if item.hidden {
                    return Err(CONFLICT.into());
                }
                rows.insert(id.clone(), fingerprint(item)?);
                if !matches!(query, ManagedRead::Version { .. }) {
                    changed.push(super::query::managed_projection(
                        base,
                        item,
                        match &query {
                            ManagedRead::Edit { .. } => "edit",
                            ManagedRead::Remove { .. } => "remove",
                            ManagedRead::Check { field, .. }
                                if matches!(
                                    field.as_str(),
                                    "import"
                                        | "rename"
                                        | "websiteAdd"
                                        | "websiteEdit"
                                        | "directory"
                                        | "arguments"
                                        | "icon"
                                        | "artwork"
                                ) =>
                            {
                                field
                            }
                            _ => return Err(CONFLICT.into()),
                        },
                    )?);
                }
            }
        }
    }
    Ok(IconLibraryDelta {
        revision: String::new(),
        order: vec![],
        managed_versions: Some(rows),
        changed,
    })
}

pub(super) fn library_version(snapshot: &IconSnapshot) -> Result<String, String> {
    versions(snapshot)?
        .remove("")
        .ok_or_else(|| CONFLICT.into())
}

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
    let path = managed_base(app).join(IconSource::Library.snapshot_file_name());
    read_guarded(&path, id, expected)
}

fn read_guarded(
    path: &std::path::Path,
    id: Option<&str>,
    expected: &str,
) -> Result<IconSnapshot, String> {
    let snapshot = strict_snapshot(path)?;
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
    managed_versions: Option<serde_json::Value>,
) -> Result<Option<IconLibraryDelta>, String> {
    let _library = lock_icon_library()?;
    if let Some(value) = managed_versions {
        if revision.is_some() || only_if_changed.is_some() {
            return Err(CONFLICT.into());
        }
        let query = if value == true {
            ManagedRead::Baseline
        } else {
            serde_json::from_value(value).map_err(|_| CONFLICT)?
        };
        return read_managed(&managed_base(app), query).map(Some);
    }
    let mut last = LAST.lock().map_err(|error| error.to_string())?;
    let previous = last
        .as_ref()
        .filter(|index| Some(index.revision.as_str()) == revision);
    if only_if_changed == Some(true)
        && previous.is_some_and(|index| index.unchanged(stamp(app, side)))
    {
        return Ok(None);
    }
    let snapshot = load_icon_library_query_snapshot(app)?;
    let icons = snapshot_to_ordered_desktop_icons(&snapshot_base_dir(app)?, &snapshot, side)
        .into_iter()
        .map(|(_, icon)| icon)
        .collect();
    let (next, delta) = diff(previous, stamp(app, side), icons);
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

    fn managed_fixture() -> IconSnapshot {
        serde_json::from_str(r#"{"version":2,"icons":[
          {"id":"a","key":"a","name":"A","path":"a","target_path":"a","display_order":1,"item_type":"executable","launch_arguments":"private","hidden":false,"automatic_target_icon_cache":true},
          {"id":"b","key":"b","name":"B","path":"b","target_path":"b","display_order":2,"item_type":"website","hidden":false,"icon":"icons/library/unreadable.img"},
          {"id":"c","key":"c","name":"C","path":"c","target_path":"c","display_order":3,"item_type":"website","hidden":true}
        ]}"#).unwrap()
    }

    #[test]
    fn scoped_projection_has_no_migration_or_cache_side_effects() {
        let directory = crate::imported_files::tests::TestDirectory::new("managed-read");
        let base = &directory.0;
        let missing = base.join("missing");
        assert!(read_managed(&missing, ManagedRead::Baseline).is_err());
        assert!(!missing.exists());
        let path = base.join(IconSource::Library.snapshot_file_name());
        let bytes = serde_json::to_vec(&managed_fixture()).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let initial = read_managed(base, ManagedRead::Baseline).unwrap();
        assert!(initial.changed.is_empty() && initial.order.is_empty());
        let versions = initial.managed_versions.unwrap();
        assert_eq!(versions.len(), 1);
        assert!(read_guarded(&path, None, &versions[""]).is_ok());
        let edit = read_managed(base, ManagedRead::Edit { id: "a".into() }).unwrap();
        assert_eq!(edit.changed.len(), 1);
        assert_eq!(edit.changed[0].launch_arguments, "private");
        let tokens = edit.managed_versions.unwrap();
        assert_eq!(tokens.len(), 1);
        assert!(read_guarded(&path, Some("a"), &tokens["a"]).is_ok());
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        assert_eq!(std::fs::read_dir(base).unwrap().count(), 1);
    }

    #[test]
    fn managed_readback_is_field_scoped_and_never_falls_back_to_hidden_or_source_paths() {
        let directory = crate::imported_files::tests::TestDirectory::new("managed-visibility");
        let base = &directory.0;
        let path = base.join(IconSource::Library.snapshot_file_name());
        let bytes = serde_json::to_vec(&managed_fixture()).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let check = read_managed(
            base,
            ManagedRead::Check {
                id: "a".into(),
                field: "rename".into(),
            },
        )
        .unwrap();
        assert_eq!(check.changed[0].name, "A");
        assert!(check.changed[0].launch_arguments.is_empty() && check.changed[0].path.is_empty());
        assert!(read_managed(base, ManagedRead::Edit { id: "b".into() }).is_err());
        assert!(read_managed(base, ManagedRead::Remove { id: "b".into() }).is_ok());
        assert!(read_managed(base, ManagedRead::Version { id: "c".into() }).is_err());
        assert!(read_managed(base, ManagedRead::Edit { id: "c".into() }).is_err());
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        assert_eq!(std::fs::read_dir(base).unwrap().count(), 1);
    }

    #[test]
    fn managed_edit_returns_the_existing_original_without_thumbnail_registration() {
        let directory = crate::imported_files::tests::TestDirectory::new("managed-cache");
        let base = &directory.0;
        let path = base.join(IconSource::Library.snapshot_file_name());
        std::fs::write(path, serde_json::to_vec(&managed_fixture()).unwrap()).unwrap();
        let cache = base.join("icons/library/unreadable.img");
        std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
        image::DynamicImage::new_rgba8(2, 2)
            .save_with_format(&cache, image::ImageFormat::Png)
            .unwrap();
        let edit = read_managed(base, ManagedRead::Edit { id: "b".into() }).unwrap();
        assert!(edit.changed[0]
            .icon_base64
            .starts_with("data:image/png;base64,"));
        assert_eq!(
            std::fs::read_dir(cache.parent().unwrap()).unwrap().count(),
            1
        );
    }

    #[test]
    fn both_managed_reads_and_writes_reject_legacy_or_ambiguous_rows() {
        use serde_json::json;
        let directory = crate::imported_files::tests::TestDirectory::new("managed-invalid");
        let path = directory.0.join(IconSource::Library.snapshot_file_name());
        let fixture = managed_fixture();
        let valid = fingerprint(&fixture.icons[0]).unwrap();
        for case in [
            "version",
            "duplicate",
            "hidden",
            "launch_arguments",
            "working_directory",
            "order",
            "icons",
        ] {
            let mut raw = serde_json::to_value(&fixture).unwrap();
            match case {
                "version" => raw["version"] = json!(1),
                "duplicate" => raw["icons"][2]["id"] = json!("a"),
                "order" => raw["icons"][1]["display_order"] = json!(1),
                "icons" => raw["icons"][1]["icons"] = json!({}),
                field => {
                    raw["icons"][1].as_object_mut().unwrap().remove(field);
                }
            }
            let bytes = serde_json::to_vec(&raw).unwrap();
            std::fs::write(&path, &bytes).unwrap();
            assert!(
                read_managed(&directory.0, ManagedRead::Baseline).is_err(),
                "{case}"
            );
            assert!(
                read_managed(&directory.0, ManagedRead::Edit { id: "a".into() }).is_err(),
                "{case}"
            );
            assert!(read_guarded(&path, Some("a"), &valid).is_err(), "{case}");
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn guards_track_ui_changes_not_queries_and_exclude_hidden_entries() {
        let mut snapshot: IconSnapshot = serde_json::from_str(r#"{"version":2,"icons":[{"id":"a","key":"a","name":"A","path":"a","target_path":"a","display_order":1,"item_type":"website","hidden":false}]}"#).unwrap();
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
