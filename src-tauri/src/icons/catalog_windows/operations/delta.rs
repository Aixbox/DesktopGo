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
use crate::icons::models::{DesktopIcon, IconLibraryDelta};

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
