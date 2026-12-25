use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::icons::models::{
    DesktopIcon, DragOutKind, IconManagerItem, IconSnapshot, SnapshotIconItem,
};
use crate::icons::search_icon_plan::{is_special_shell_path, is_uwp_shell_path};
use crate::icons::url_shortcut::{is_url_shortcut, read_url_shortcut};

use super::item::{
    has_extension, is_web_url, normalize_icon_text_color, resolved_icon_color, resolved_icon_source,
};
use super::preview;
use super::shell_entry::{drag_out_path, is_direct_shortcut, shell_entry_path};

pub(super) fn snapshot_to_ordered_desktop_icons(
    base_dir: &Path,
    snapshot: &IconSnapshot,
    side: u32,
) -> Vec<(u64, DesktopIcon)> {
    let mut urls = preview::register(base_dir, snapshot, side);
    let mut ordered_items = snapshot
        .icons
        .iter()
        .filter(|item| !item.hidden)
        .collect::<Vec<_>>();
    ordered_items.sort_by_key(|item| item.display_order);
    let entry_dir = base_dir.join("icon-library-entries");

    ordered_items
        .into_iter()
        .map(|item| {
            (
                item.display_order,
                DesktopIcon {
                    id: item.id.clone(),
                    name: item.name.clone(),
                    path: item.path.clone(),
                    shell_path: shell_entry_path(item, &entry_dir).to_string(),
                    drag_out_kind: drag_out_path(item, &entry_dir)
                        .map(Path::new)
                        .filter(|path| path.is_file())
                        .map(|path| {
                            if has_extension(path, "lnk") || has_extension(path, "url") {
                                DragOutKind::Shortcut
                            } else {
                                DragOutKind::File
                            }
                        }),
                    target_path: item.target_path.clone(),
                    is_direct_shortcut: is_direct_shortcut(item, &entry_dir),
                    launch_arguments: item.launch_arguments.clone(),
                    working_directory: item.working_directory.clone(),
                    custom_icon_path: item.custom_icon_path.clone(),
                    icon_base64: urls.remove(&item.id).unwrap_or_default(),
                    icon_source: resolved_icon_source(item),
                    icon_color: resolved_icon_color(item),
                    icon_text: item.icon_text.clone(),
                    icon_text_color: normalize_icon_text_color(&item.icon_text_color),
                    item_type: item.item_type.clone(),
                    origin: item.origin.clone(),
                },
            )
        })
        .collect()
}

pub(super) fn snapshot_to_ordered_icon_manager_items(
    base_dir: &Path,
    snapshot: &IconSnapshot,
    side: u32,
    hidden: bool,
) -> Vec<(u64, IconManagerItem)> {
    let mut urls = preview::register(base_dir, snapshot, side);
    let mut ordered_items = snapshot
        .icons
        .iter()
        .filter(|item| item.hidden == hidden)
        .collect::<Vec<_>>();
    ordered_items.sort_by_key(|item| item.display_order);
    let entry_dir = base_dir.join("icon-library-entries");

    ordered_items
        .into_iter()
        .map(|item| {
            (
                item.display_order,
                IconManagerItem {
                    id: item.id.clone(),
                    name: item.name.clone(),
                    path: item.path.clone(),
                    shell_path: shell_entry_path(item, &entry_dir).to_string(),
                    target_path: item.target_path.clone(),
                    is_direct_shortcut: is_direct_shortcut(item, &entry_dir),
                    launch_arguments: item.launch_arguments.clone(),
                    working_directory: item.working_directory.clone(),
                    custom_icon_path: item.custom_icon_path.clone(),
                    icon_base64: urls.remove(&item.id).unwrap_or_default(),
                    icon_source: resolved_icon_source(item),
                    icon_color: resolved_icon_color(item),
                    icon_text: item.icon_text.clone(),
                    icon_text_color: normalize_icon_text_color(&item.icon_text_color),
                    item_type: item.item_type.clone(),
                    origin: item.origin.clone(),
                    hidden: item.hidden,
                },
            )
        })
        .collect()
}

#[cfg(test)]
mod audit_tests;

// Never resolve shortcuts, open URLs, follow junctions, or query a mapped share.
// Drive type is checked before accessing any path on that volume.
fn audit_access(path: &Path) -> Result<(), ErrorKind> {
    use std::os::windows::fs::MetadataExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT};
    let drive = path.as_os_str().as_encoded_bytes()[0];
    let root = [drive as u16, 58, 92, 0];
    const DRIVE_FIXED: u32 = 3;
    if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
        return Err(ErrorKind::Unsupported);
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        let metadata = current.symlink_metadata().map_err(|e| e.kind())?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(ErrorKind::Unsupported);
        }
    }
    Ok(())
}

fn audit_local_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
        && !value[3..].contains([':', '*', '?', '"', '<', '>', '|'])
        && !value.chars().any(char::is_control)
        && !value[3..].split(['/', '\\']).any(|part| {
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_uppercase();
            part.ends_with(['.', ' '])
                || matches!(
                    stem.as_str(),
                    "AUX" | "NUL" | "CON" | "PRN" | "CONIN$" | "CONOUT$"
                )
                || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.chars().count() == 4)
        })
}

pub(super) fn audit_icon_reason(item: &SnapshotIconItem) -> Option<&'static str> {
    audit_reason_with(item, audit_access)
}

fn audit_reason_with(
    item: &SnapshotIconItem,
    access: impl Fn(&Path) -> Result<(), ErrorKind>,
) -> Option<&'static str> {
    let unknown = Some("target_unresolved");
    if item.item_type == "website" && is_web_url(&item.target_path) {
        return None;
    }
    if !matches!(
        item.item_type.as_str(),
        "shortcut" | "executable" | "file" | "folder"
    ) || !audit_local_path(&item.path)
        || (!audit_local_path(&item.target_path) && !is_web_url(&item.target_path))
    {
        return unknown;
    }
    match probe_path(Path::new(&item.path), &access) {
        PathStatus::Missing => return Some("entry_missing"),
        PathStatus::Unknown => return unknown,
        PathStatus::Present => {}
    }
    if is_web_url(&item.target_path) || item.target_path == item.path {
        return None;
    }
    match probe_path(Path::new(&item.target_path), access) {
        PathStatus::Missing => Some("target_missing"),
        PathStatus::Unknown => unknown,
        PathStatus::Present => None,
    }
}

pub(super) fn invalid_icon_reason(item: &SnapshotIconItem) -> Option<&'static str> {
    let entry_path = item.path.trim();
    if is_non_filesystem_path(entry_path) {
        return None;
    }
    if entry_path.is_empty() {
        return Some("entry_missing");
    }
    let entry = Path::new(entry_path);
    let entry_status = probe_path(entry, filesystem_access);
    if entry_status == PathStatus::Missing {
        return Some("entry_missing");
    }

    let target_path = item.target_path.trim();
    if target_path.is_empty() {
        if entry_status != PathStatus::Present || item.item_type != "shortcut" {
            return None;
        }
        if has_extension(entry, "lnk") {
            return super::super::platform_windows::resolve_lnk(entry)
                .map(|target| invalid_target(&target))
                .unwrap_or(Some("target_unresolved"));
        }
        if is_url_shortcut(entry) {
            // Parsing is only needed for legacy records with no cached URL.
            // A read failure leaves the status unknown.
            return read_url_shortcut(entry)
                .filter(|info| info.target.trim().is_empty())
                .map(|_| "target_unresolved");
        }
        return None;
    }
    (target_path != entry_path)
        .then(|| invalid_target(target_path))
        .flatten()
}

fn is_non_filesystem_path(path: &str) -> bool {
    is_web_url(path)
        || is_special_shell_path(path)
        || is_uwp_shell_path(path)
        || path
            .split_once("://")
            .is_some_and(|(scheme, _)| scheme.len() > 1)
}

pub(super) fn invalid_target(target: &str) -> Option<&'static str> {
    (!is_non_filesystem_path(target)
        && probe_path(Path::new(target), filesystem_access) == PathStatus::Missing)
        .then_some("target_missing")
}

#[derive(Debug, PartialEq, Eq)]
enum PathStatus {
    Present,
    Missing,
    Unknown,
}

fn filesystem_access(path: &Path) -> Result<(), ErrorKind> {
    path.metadata().map(|_| ()).map_err(|error| error.kind())
}

fn probe_path(path: &Path, access: impl Fn(&Path) -> Result<(), ErrorKind>) -> PathStatus {
    match access(path) {
        Ok(()) => PathStatus::Present,
        Err(ErrorKind::NotFound) => match filesystem_root(path) {
            Some(root) if root != path && access(&root).is_ok() => PathStatus::Missing,
            Some(_) => PathStatus::Unknown,
            None if !path.has_root()
                && path
                    .components()
                    .next()
                    .is_some_and(|component| !matches!(component, Component::Prefix(_))) =>
            {
                PathStatus::Missing
            }
            None => PathStatus::Unknown,
        },
        Err(_) => PathStatus::Unknown,
    }
}

fn filesystem_root(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    let Component::Prefix(prefix) = components.next()? else {
        return None;
    };
    if !path.has_root() {
        return None;
    }
    let mut root = prefix.as_os_str().to_os_string();
    root.push("\\");
    Some(PathBuf::from(root))
}

pub(super) fn invalid_icon_reason_for_entry(
    snapshot: &crate::icons::models::IconSnapshot,
    path: &str,
    icon_id: Option<&str>,
) -> Option<&'static str> {
    snapshot
        .icons
        .iter()
        .find(|item| match icon_id {
            Some(id) => item.id == id,
            None => item.path.eq_ignore_ascii_case(path),
        })
        .and_then(invalid_icon_reason)
}

#[cfg(test)]
mod invalid_icon_tests {
    use super::*;

    fn item(path: String, target_path: String, item_type: &str) -> SnapshotIconItem {
        SnapshotIconItem {
            id: "test".to_string(),
            key: "test".to_string(),
            display_order: 0,
            name: "test".to_string(),
            path,
            target_path,
            launch_arguments: String::new(),
            working_directory: String::new(),
            custom_icon_path: String::new(),
            icon_source: String::new(),
            icon_color: String::new(),
            icon_text: String::new(),
            icon_text_color: String::new(),
            item_type: item_type.to_string(),
            origin: "import".to_string(),
            drag_out_source: String::new(),
            hidden: false,
            icon: String::new(),
            automatic_target_icon_cache: false,
            automatic_target_icon_cache_version: 0,
            legacy_icons: None,
        }
    }

    #[test]
    fn hidden_manager_scope_is_exclusive_and_preserves_legacy_rows() {
        let snapshot = serde_json::from_value(serde_json::json!({
            "version": 1,
            "icons": [
                {"id":"a","key":"a","name":"visible","path":"a","target_path":"a","item_type":"file"},
                {"id":"b","key":"b","name":"private","path":"b","target_path":"b","item_type":"file","hidden":true}
            ]
        })).unwrap();
        let base = Path::new("");
        let visible = snapshot_to_ordered_icon_manager_items(base, &snapshot, 64, false);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].1.id, "a");
        let hidden = snapshot_to_ordered_icon_manager_items(base, &snapshot, 64, true);
        assert_eq!(hidden.len(), 1);
        assert_eq!(hidden[0].1.id, "b");
        let desktop = snapshot_to_ordered_desktop_icons(base, &snapshot, 64);
        assert_eq!(desktop.len(), 1);
        assert_eq!(desktop[0].1.id, "a");
    }

    #[test]
    fn directories_and_urls_are_valid_targets() {
        let directory = std::env::temp_dir();
        assert_eq!(
            invalid_icon_reason(&item(
                directory.to_string_lossy().into_owned(),
                directory.to_string_lossy().into_owned(),
                "folder",
            )),
            None
        );

        assert_eq!(
            invalid_icon_reason(&item(
                "https://example.com".to_string(),
                "https://example.com".to_string(),
                "website",
            )),
            None
        );
    }

    #[test]
    fn definite_missing_entry_and_target_are_reported() {
        let missing =
            std::env::temp_dir().join(format!("desktopgo-missing-{}.exe", uuid::Uuid::new_v4()));
        let missing_path = missing.to_string_lossy().into_owned();
        assert_eq!(
            invalid_icon_reason(&item(missing_path.clone(), missing_path, "executable")),
            Some("entry_missing")
        );

        let entry =
            std::env::temp_dir().join(format!("desktopgo-entry-{}.lnk", uuid::Uuid::new_v4()));
        std::fs::write(&entry, b"shortcut").unwrap();
        let missing_target =
            std::env::temp_dir().join(format!("desktopgo-target-{}.exe", uuid::Uuid::new_v4()));
        assert_eq!(
            invalid_icon_reason(&item(
                entry.to_string_lossy().into_owned(),
                missing_target.to_string_lossy().into_owned(),
                "shortcut"
            )),
            Some("target_missing")
        );
        std::fs::remove_file(entry).unwrap();
    }

    #[test]
    fn missing_shortcut_blocks_its_menu_but_does_not_block_a_live_target() {
        let entry = std::env::temp_dir().join(format!(
            "desktopgo-invalid-entry-{}.lnk",
            uuid::Uuid::new_v4()
        ));
        let entry_path = entry.to_string_lossy().into_owned();
        let target_path = std::env::temp_dir().to_string_lossy().into_owned();
        let snapshot = crate::icons::models::IconSnapshot {
            version: 1,
            icons: vec![item(entry_path.clone(), target_path.clone(), "shortcut")],
        };

        assert_eq!(
            invalid_icon_reason_for_entry(&snapshot, &entry_path, None),
            Some("entry_missing")
        );
        assert_eq!(
            invalid_icon_reason_for_entry(&snapshot, &target_path, Some("test")),
            Some("entry_missing")
        );
        assert_eq!(
            invalid_icon_reason_for_entry(&snapshot, &target_path, None),
            None
        );
    }

    #[test]
    fn shell_and_unavailable_roots_are_not_marked_missing() {
        let shell = item(
            "shell:AppsFolder\\Example".to_string(),
            "shell:AppsFolder\\Example".to_string(),
            "special",
        );
        assert_eq!(invalid_icon_reason(&shell), None);
        assert_eq!(
            probe_path(
                Path::new(r"\\desktopgo-unreachable-host\unavailable\app.exe"),
                |_| Err(ErrorKind::NotFound),
            ),
            PathStatus::Unknown
        );
    }
}
