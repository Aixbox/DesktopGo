use super::*;
use crate::icons::models::{IconLibraryDelta, IconSnapshot};
use std::collections::HashMap;

fn policy(app: &tauri::AppHandle) -> Result<[bool; 2], String> {
    let store = crate::storage_profile::settings_store(app).map_err(|_| CONFLICT)?;
    // entries() snapshots both preferences under one store lock. No default
    // substitution on protected writes, and no reread after cleanup starts.
    let settings: HashMap<_, _> = store.entries().into_iter().collect();
    let read = |key: &str| settings.get(key).and_then(|v| v.as_bool()).ok_or(CONFLICT);
    Ok([
        read(DELETE_SOURCE_SETTING_KEY)?,
        read(DELETE_NEW_FILE_SOURCE_SETTING_KEY)?,
    ])
}

fn snapshot(app: &tauri::AppHandle) -> Result<IconSnapshot, String> {
    delta::strict_snapshot(&delta::managed_base(app).join(IconSource::Library.snapshot_file_name()))
}

fn version(batch: &Batch, snapshot: &IconSnapshot, current: [bool; 2]) -> Result<String, String> {
    if current != batch.policy {
        return Err(CONFLICT.into());
    }
    let mut by_id: HashMap<_, _> = snapshot.icons.iter().map(|i| (&i.id, i)).collect();
    if by_id.len() != snapshot.icons.len() || batch.items.is_empty() {
        return Err(CONFLICT.into());
    }
    // Recycling a folder must not silently include a keep-only member of
    // the same batch. Compare whole path components, not string prefixes.
    let approved: HashSet<_> = batch
        .items
        .iter()
        .filter(|i| !i.preserve_source_files)
        .map(|i| PathBuf::from(i.path.to_lowercase()))
        .collect();
    if batch
        .items
        .iter()
        .filter(|i| i.preserve_source_files)
        .any(|i| {
            Path::new(&i.path.to_lowercase())
                .ancestors()
                .any(|p| approved.contains(p))
        })
    {
        return Err(CONFLICT.into());
    }
    let mut rows = Vec::new();
    for displayed in &batch.items {
        let row = by_id.remove(&displayed.id).ok_or(CONFLICT)?;
        if row.hidden != batch.hidden
            || row.name != displayed.name
            || row.path != displayed.path
            || row.target_path != displayed.target_path
            || row.id.is_empty()
            || row.id == "desktopgo-hidden-icons"
            || row.path == "desktopgo://hidden-icons"
        {
            return Err(CONFLICT.into());
        }
        if batch.mode == Mode::Invalid {
            if displayed.reason.is_none() || invalid_icon_reason(row) != displayed.reason.as_deref()
            {
                return Err(CONFLICT.into());
            }
        } else if displayed.reason.is_some()
            || displayed.item_type.as_ref() != Some(&row.item_type)
            || displayed.origin.as_ref() != Some(&row.origin)
        {
            return Err(CONFLICT.into());
        }
        if !displayed.preserve_source_files
            && (!(current[0] || (current[1] && row.origin == "new"))
                || matches!(row.item_type.as_str(), "website" | "special")
                || row.path.is_empty()
                || row.path.contains(['\0', '*']))
        {
            return Err(CONFLICT.into());
        }
        rows.push(row);
    }
    // Bind all stored fields, order, visibility, displayed identities, and the
    // exact preserve mask in a single receipt. It is NOT an access grant.
    delta::fingerprint(&(batch, rows))
}

pub(crate) fn manual_snapshot(
    app: &tauri::AppHandle,
    batch: &Batch,
    grant: &EditAccess<'_>,
) -> Result<IconLibraryDelta, String> {
    let _library = lock_icon_library()?;
    grant.check()?;
    let receipt = version(batch, &snapshot(app)?, policy(app)?)?;
    grant.check()?;
    Ok(IconLibraryDelta {
        managed_versions: Some([(String::new(), receipt)].into()),
        changed: vec![],
        order: vec![],
        revision: String::new(),
    })
}

pub(super) fn verify(
    app: &tauri::AppHandle,
    batch: &Batch,
    expected: &str,
) -> Result<IconSnapshot, String> {
    let snapshot = snapshot(app)?;
    if version(batch, &snapshot, policy(app)?)? != expected || policy(app)? != batch.policy {
        return Err(CONFLICT.into());
    }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manual_batch_binds_every_row_and_policy_before_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let mut snapshot: IconSnapshot =
            serde_json::from_value(json!({"version":2,"icons":[]})).unwrap();
        let mut batch: Batch = serde_json::from_value(
            json!({"mode":"launchpad","hidden":false,"policy":[true,false],"items":[]}),
        )
        .unwrap();
        for id in ["a", "b"] {
            let path = dir.path().join(id);
            std::fs::write(&path, []).unwrap();
            snapshot.icons.push(serde_json::from_value(json!({"id":id,"name":id,"key":id,"target_path":"target","path":path,"item_type":"file"})).unwrap());
            batch.items.push(serde_json::from_value(json!({"id":id,"name":id,"targetPath":"target","path":path,"itemType":"file","origin":"import","preserveSourceFiles":id=="a"})).unwrap());
        }
        let policy = batch.policy;
        let expected = version(&batch, &snapshot, policy).unwrap();
        assert!(version(&batch, &snapshot, [false, false]).is_err());
        for edit in [
            "rename",
            "target",
            "hidden",
            "missing",
            "duplicate",
            "arguments",
            "virtual",
        ] {
            let mut changed = snapshot.clone();
            match edit {
                "rename" => changed.icons[1].name.push('!'),
                "target" => changed.icons[1].target_path.push('!'),
                "hidden" => changed.icons[1].hidden = true,
                "missing" => {
                    changed.icons.pop();
                }
                "duplicate" => changed.icons.push(changed.icons[0].clone()),
                "arguments" => changed.icons[1].launch_arguments.push('!'),
                _ => changed.icons[1].path = "desktopgo://hidden-icons".into(),
            }
            assert_ne!(
                version(&batch, &changed, policy).ok().as_ref(),
                Some(&expected)
            );
        }
        let protected = batch.items[0].path.clone();
        batch.items[0].path = batch.items[1].path.clone();
        snapshot.icons[0].path = batch.items[1].path.clone();
        assert!(version(&batch, &snapshot, policy).is_err());
        snapshot.icons[0].path = protected.clone();
        batch.items[0].path = protected;
        batch.items[0].preserve_source_files = false;
        assert_ne!(version(&batch, &snapshot, policy).unwrap(), expected);
        batch.items[0].preserve_source_files = true;
        assert_eq!(version(&batch, &snapshot, policy).unwrap(), expected);
        let (outcomes, result) = delete_items_filtered(
            &snapshot.icons,
            &dir.path().join("managed"),
            |_| Ok(()),
            || manual_policy(&batch),
            |paths| {
                assert_eq!(paths, &[dir.path().join("b")]);
                std::fs::remove_file(&paths[0]).unwrap();
                Ok(())
            },
        );
        result.unwrap();
        assert_eq!(outcomes, [SourceResult::Kept, SourceResult::Recycled]);
        assert!(dir.path().join("a").is_file());
    }
}
