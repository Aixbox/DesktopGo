use std::path::Path;

use crate::icons::models::SnapshotIconItem;

/// Documents (including .url files) are wrapped in private .lnk entries during
/// import. Shell file operations must address the document, not that wrapper.
/// Application shortcuts keep their own entry so renaming one never renames
/// the executable or command it launches.
pub(super) fn shell_entry_path<'a>(item: &'a SnapshotIconItem, entry_dir: &Path) -> &'a str {
    if Path::new(&item.path).parent() != Some(entry_dir) {
        return &item.path;
    }
    let target = Path::new(&item.target_path);
    if !target.is_absolute() {
        return &item.path;
    }
    let extension = target
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    let is_program = matches!(
        extension.to_ascii_lowercase().as_str(),
        "exe" | "com" | "bat" | "cmd" | "ps1" | "vbs" | "js" | "msc"
    );
    if is_program && item.origin != "new" && !target.is_dir() {
        &item.path
    } else {
        &item.target_path
    }
}

pub(super) fn drag_out_path<'a>(item: &'a SnapshotIconItem, entry_dir: &Path) -> Option<&'a str> {
    if matches!(item.item_type.as_str(), "folder" | "website" | "special")
        || !Path::new(&item.path).is_absolute()
    {
        return None;
    }
    // Legacy managed entries have no record of what was imported. Their link
    // is the only unambiguous object to move, even if it resolves to a document.
    if Path::new(&item.path).parent() == Some(entry_dir) && !item.drag_out_source.is_empty() {
        return Some(&item.drag_out_source);
    }
    Some(&item.path)
}

pub(super) fn is_direct_shortcut(item: &SnapshotIconItem, entry_dir: &Path) -> bool {
    item.item_type == "shortcut"
        && (super::item::has_extension(Path::new(&item.path), "lnk")
            || super::item::has_extension(Path::new(&item.path), "url"))
        && Path::new(&item.path).parent() != Some(entry_dir)
}

#[cfg(test)]
mod drag_out_tests {
    use super::drag_out_path;
    use crate::icons::models::SnapshotIconItem;
    use std::path::Path;

    fn item(path: &str, target: &str) -> SnapshotIconItem {
        serde_json::from_value(serde_json::json!({
            "id": "id", "key": "key", "name": "name", "item_type": "shortcut",
            "path": path, "target_path": target
        }))
        .unwrap()
    }

    #[test]
    fn resolves_recorded_entities_without_dereferencing_legacy_links() {
        let entry_dir = Path::new(r"C:\managed");
        let managed = r"C:\managed\entry.lnk";
        let mut entry = item(managed, r"C:\App\program.exe");
        assert_eq!(drag_out_path(&entry, entry_dir), Some(managed));
        for entity in [
            r"C:\Docs\notes.txt",
            r"C:\Imported Files\site.url",
            r"C:\Imported Files\program.lnk",
        ] {
            entry.drag_out_source = entity.into();
            assert_eq!(drag_out_path(&entry, entry_dir), Some(entity));
        }
        let link = r"C:\Imported Files\site.url";
        assert_eq!(
            drag_out_path(&item(link, "https://example.com"), entry_dir),
            Some(link)
        );
        for virtual_path in ["https://example.com", r"shell:AppsFolder\app", "::{GUID}"] {
            assert_eq!(
                drag_out_path(&item(virtual_path, virtual_path), entry_dir),
                None
            );
        }
    }
}
