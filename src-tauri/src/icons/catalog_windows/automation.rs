//! No migration, thumbnail generation or shell resolution. Never call the UI library reader here.
use super::source::{IconSource, ICON_SNAPSHOT_VERSION};
use super::storage::{audit_items, lock_icon_library};
use crate::icons::models::SnapshotIconItem;
use crate::storage_profile::{scoped_dir, Profile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tauri::Manager;

const UNAVAILABLE: &str = "Automation inventory unavailable";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Scope {
    Baseline,
    Members { ids: Vec<String> },
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Projection {
    Baseline(Vec<String>),
    Members(Vec<Member>),
}

#[derive(Serialize)]
pub(crate) struct Member {
    id: String,
    name: String,
    application: bool,
    revision: String,
}

// The only library-wide operation is registering already-existing IDs on grant or
// resume. Do not deserialize display text, launch options or icon data here.
fn baseline(bytes: &[u8]) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct Library {
        version: u32,
        icons: Vec<Row>,
    }
    #[derive(Deserialize)]
    struct Row {
        id: String,
        hidden: bool,
        path: String,
        icons: Option<serde::de::IgnoredAny>,
    }
    let data: Library = serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?;
    if data.version != ICON_SNAPSHOT_VERSION {
        return Err(UNAVAILABLE.into());
    }
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for row in data.icons {
        if row.icons.is_some()
            || row.id.is_empty()
            || row.id.len() > 128
            || !row
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            || !seen.insert(row.id.clone())
        {
            return Err(UNAVAILABLE.into());
        }
        if !row.hidden
            && row.id != "desktopgo-hidden-icons"
            && row.path != "desktopgo://hidden-icons"
        {
            ids.push(row.id);
        }
    }
    Ok(ids)
}

fn project(item: SnapshotIconItem) -> Option<Member> {
    if item.hidden || item.id == "desktopgo-hidden-icons" || item.path == "desktopgo://hidden-icons"
    {
        return None;
    }
    if !matches!(
        item.item_type.as_str(),
        "shortcut" | "executable" | "file" | "folder" | "website"
    ) {
        return None;
    }
    let mut hash = Sha256::new();
    for field in [
        &item.item_type,
        &item.path,
        &item.target_path,
        &item.launch_arguments,
        &item.working_directory,
    ] {
        hash.update((field.len() as u64).to_le_bytes());
        hash.update(field.as_bytes());
    }
    Some(Member {
        id: item.id,
        name: item.name,
        application: item.item_type == "executable"
            || (item.item_type == "shortcut"
                && item.target_path.to_ascii_lowercase().ends_with(".exe")),
        revision: format!("{:x}", hash.finalize()),
    })
}

#[tauri::command]
pub(crate) async fn automation_icons(
    window: tauri::Window,
    scope: Scope,
) -> Result<Projection, String> {
    if !matches!(window.label(), "main" | "ai") {
        return Err(UNAVAILABLE.into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || match scope {
        Scope::Baseline => {
            let _guard = lock_icon_library()?;
            let path = scoped_dir(&app.state::<Profile>().local_root)
                .join(IconSource::Library.snapshot_file_name());
            let bytes = std::fs::read(path).map_err(|_| UNAVAILABLE)?;
            baseline(&bytes).map(Projection::Baseline)
        }
        Scope::Members { ids } => Ok(Projection::Members(
            audit_items(&app, ids)?
                .into_iter()
                .filter_map(project)
                .collect(),
        )),
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn member_excludes_private_fields_and_binds_launch_identity() {
        let mut item: SnapshotIconItem = serde_json::from_value(json!({
            "id":"a", "key":"a", "name":"Editor", "hidden":false, "item_type":"shortcut",
            "path":"private.lnk", "target_path":"private.exe", "launch_arguments":"private"
        }))
        .unwrap();
        let first = project(item.clone()).unwrap();
        assert!(first.application);
        assert!(!serde_json::to_string(&first).unwrap().contains("private"));
        item.launch_arguments.clear();
        assert_ne!(first.revision, project(item.clone()).unwrap().revision);
        item.hidden = true;
        assert!(project(item).is_none());
    }

    #[test]
    fn baseline_is_strict_and_id_only() {
        let row = json!({"id":"a", "hidden":false, "name":"private", "path":"private"});
        let read = |version: u32, icons: serde_json::Value| {
            baseline(&serde_json::to_vec(&json!({"version":version,"icons":icons})).unwrap())
        };
        assert_eq!(
            read(
                ICON_SNAPSHOT_VERSION,
                json!([row,{"id":"b","hidden":true,"path":"private"}])
            )
            .unwrap(),
            vec!["a"]
        );
        assert!(read(1, json!([row])).is_err());
        assert!(read(ICON_SNAPSHOT_VERSION, json!([row, row])).is_err());
        assert!(read(ICON_SNAPSHOT_VERSION, json!([{"id":"a","path":"x"}])).is_err());
        assert!(read(
            ICON_SNAPSHOT_VERSION,
            json!([{"id":"a","path":"x","hidden":false,"icons":{}}])
        )
        .is_err());
        assert!(serde_json::from_value::<Scope>(json!({"kind":"members","ids":null})).is_err());
    }
}
