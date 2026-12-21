use std::path::Path;

use crate::icons::models::SnapshotIconItem;
use crate::imported_files::validate_local_path;

pub(crate) fn icon_file_path(app: &tauri::AppHandle, id: &str) -> Result<String, String> {
    let entry_dir = super::storage::snapshot_base_dir(app)?.join("icon-library-entries");
    let icons = super::operations::visible_icon_entries(app)?;
    icons
        .iter()
        .find(|item| item.id == id)
        .and_then(|item| local_shell_entry(item, &entry_dir))
        .map(str::to_owned)
        .ok_or_else(|| "unavailable".into())
}

fn local_shell_entry<'a>(item: &'a SnapshotIconItem, entry_dir: &Path) -> Option<&'a str> {
    if matches!(item.item_type.as_str(), "website" | "special") {
        return None;
    }
    let value = shell_entry_path(item, entry_dir);
    let path = Path::new(value);
    validate_local_path(path).ok()?;
    path.file_name()?;
    if super::view::invalid_icon_reason(item).is_some() {
        return None;
    }
    let metadata = path.metadata().ok()?;
    (metadata.is_file() || metadata.is_dir()).then_some(value)
}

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
    if Path::new(&item.path).parent() == Some(entry_dir) {
        if !item.drag_out_source.is_empty() {
            return Some(&item.drag_out_source);
        }
        // Older files created inside DesktopGo have a known document target.
        // For imported legacy links we cannot tell what was originally dropped;
        // keep the shortcut itself rather than exposing its launch target.
        if item.origin == "new" {
            return Some(shell_entry_path(item, entry_dir));
        }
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
mod tests {
    use super::{drag_out_path, local_shell_entry};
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
    fn file_commands_use_the_native_menu_entry_and_reject_missing_or_virtual_items() {
        let temp = crate::imported_files::tests::TestDirectory::new("shell-entry");
        let library = temp.0.join("managed");
        std::fs::create_dir(&library).unwrap();
        let managed = library.join("entry.lnk");
        let link = temp.0.join("external.lnk");
        let document = temp.0.join("笔记.txt");
        let program = temp.0.join("app.exe");
        for path in [&managed, &link, &document, &program] {
            std::fs::write(path, []).unwrap();
        }
        let resolve = |entry: &Path, target: &Path| {
            let entry = item(entry.to_str().unwrap(), target.to_str().unwrap());
            local_shell_entry(&entry, &library).map(std::path::PathBuf::from)
        };
        assert_eq!(resolve(&managed, &document), Some(document.clone()));
        assert_eq!(resolve(&managed, &temp.0), Some(temp.0.clone()));
        assert_eq!(resolve(&managed, &program), Some(managed.clone()));
        assert_eq!(resolve(&link, &document), Some(link.clone()));
        std::fs::remove_file(&document).unwrap();
        assert_eq!(resolve(&managed, &document), None);
        assert_eq!(resolve(&link, &document), None);
        for path in ["https://example.com", r"shell:AppsFolder\app", "::{GUID}"] {
            assert_eq!(local_shell_entry(&item(path, path), &library), None);
        }
    }

    #[test]
    fn legacy_created_files_use_the_document_but_imported_links_keep_their_identity() {
        let entry_dir = Path::new(r"C:\managed");
        let managed = r"C:\managed\notes.lnk";
        let document = r"C:\Docs\notes.txt";
        let mut entry = item(managed, document);
        assert_eq!(drag_out_path(&entry, entry_dir), Some(managed));
        entry.origin = "new".into();
        assert_eq!(drag_out_path(&entry, entry_dir), Some(document));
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
