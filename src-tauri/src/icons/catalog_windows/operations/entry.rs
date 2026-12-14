use std::path::{Path, PathBuf};

use crate::icons::models::{
    CreateIconEntryInput, IconSnapshot, ScannedDesktopItem, SnapshotIconItem, UpdateIconEntryInput,
};
use crate::icons::platform_windows::{
    create_shortcut_windows, update_shortcut_launch_options_windows,
};
use crate::icons::search_icon_plan::{is_special_shell_path, is_uwp_shell_path};
use crate::icons::website::normalize_website_url;

use super::super::item::{
    build_import_file_path, build_scanned_item_from_path, has_extension, import_identity_key,
    is_web_url, normalize_icon_color, normalize_icon_source, normalize_icon_text_color,
};

struct RawEntryInput<'a> {
    display_name: &'a str,
    target_path: &'a str,
    origin: &'a str,
    launch_arguments: &'a str,
    working_directory: &'a str,
    custom_icon_path: &'a str,
    website_icon_base64: &'a str,
    generated_icon_base64: &'a str,
    icon_source: &'a str,
    icon_color: &'a str,
    icon_text: &'a str,
    icon_text_color: &'a str,
}

#[derive(Debug)]
pub(super) struct NormalizedIconEntry {
    pub display_name: String,
    pub launch_arguments: String,
    pub working_directory: String,
    pub custom_icon_path: String,
    pub website_icon_base64: String,
    pub generated_icon_base64: String,
    pub icon_source: String,
    pub icon_color: String,
    pub icon_text: String,
    pub icon_text_color: String,
    pub is_web: bool,
    pub is_special: bool,
    pub source_path: PathBuf,
    pub scanned_item: ScannedDesktopItem,
    /// 图标来源标记：new = 应用内"新建"创建；import = 导入。
    pub origin: String,
}

impl NormalizedIconEntry {
    pub fn from_create(input: &CreateIconEntryInput) -> Result<Self, String> {
        Self::normalize(
            RawEntryInput {
                display_name: &input.display_name,
                target_path: &input.target_path,
                origin: &input.origin,
                launch_arguments: &input.launch_arguments,
                working_directory: &input.working_directory,
                custom_icon_path: &input.custom_icon_path,
                website_icon_base64: &input.website_icon_base64,
                generated_icon_base64: &input.generated_icon_base64,
                icon_source: &input.icon_source,
                icon_color: &input.icon_color,
                icon_text: &input.icon_text,
                icon_text_color: &input.icon_text_color,
            },
            false,
        )
    }

    pub fn from_update(input: &UpdateIconEntryInput) -> Result<Self, String> {
        Self::normalize(
            RawEntryInput {
                display_name: &input.display_name,
                target_path: &input.target_path,
                origin: &input.origin,
                launch_arguments: &input.launch_arguments,
                working_directory: &input.working_directory,
                custom_icon_path: &input.custom_icon_path,
                website_icon_base64: &input.website_icon_base64,
                generated_icon_base64: &input.generated_icon_base64,
                icon_source: &input.icon_source,
                icon_color: &input.icon_color,
                icon_text: &input.icon_text,
                icon_text_color: &input.icon_text_color,
            },
            true,
        )
    }

    fn normalize(
        raw: RawEntryInput<'_>,
        allow_generated_custom_icon: bool,
    ) -> Result<Self, String> {
        let display_name = raw.display_name.trim().to_string();
        if display_name.is_empty() {
            return Err("Display name is required".to_string());
        }
        let raw_target_path = raw.target_path.trim();
        if raw_target_path.is_empty() {
            return Err("Target path is required".to_string());
        }

        let is_web = is_web_url(raw_target_path);
        // 商店应用目标（shell:AppsFolder\<AUMID>）与控制面板等 shell 命名空间
        // 条目同属「特殊路径」：没有文件可校验，也不该带启动参数和工作目录。
        let is_special =
            is_special_shell_path(raw_target_path) || is_uwp_shell_path(raw_target_path);
        let target_path_text = if is_web {
            normalize_website_url(raw_target_path)?.to_string()
        } else {
            raw_target_path.to_string()
        };
        let launch_arguments = normalized_local_value(is_web || is_special, raw.launch_arguments);
        let working_directory = normalized_local_value(is_web || is_special, raw.working_directory);
        let custom_icon_path = raw.custom_icon_path.trim().to_string();
        let generated_icon_base64 = raw.generated_icon_base64.trim().to_string();
        let icon_source = normalize_icon_source(raw.icon_source, &custom_icon_path);
        validate_paths(
            &working_directory,
            &custom_icon_path,
            allow_generated_custom_icon
                && icon_source == "custom"
                && !generated_icon_base64.is_empty(),
        )?;

        let source_path = PathBuf::from(&target_path_text);
        let scanned_item = scanned_item(
            &source_path,
            is_web,
            is_special,
            &display_name,
            &target_path_text,
        )?;
        Ok(Self {
            display_name,
            launch_arguments,
            working_directory,
            custom_icon_path,
            website_icon_base64: raw.website_icon_base64.trim().to_string(),
            generated_icon_base64,
            icon_color: normalize_icon_color(raw.icon_color),
            icon_text_color: if icon_source == "text" {
                normalize_icon_text_color(raw.icon_text_color)
            } else {
                String::new()
            },
            icon_text: if icon_source == "text" {
                raw.icon_text.trim().to_string()
            } else {
                String::new()
            },
            icon_source,
            is_web,
            is_special,
            source_path,
            scanned_item,
            // 仅识别 new/import 两个标记，其余一律归为导入。
            origin: if raw.origin.trim() == "new" {
                "new".to_string()
            } else {
                "import".to_string()
            },
        })
    }

    pub fn apply_metadata(&self, item: &mut SnapshotIconItem) {
        item.name.clone_from(&self.display_name);
        item.launch_arguments.clone_from(&self.launch_arguments);
        item.working_directory.clone_from(&self.working_directory);
        item.custom_icon_path.clone_from(&self.custom_icon_path);
        item.icon_source.clone_from(&self.icon_source);
        item.icon_color.clone_from(&self.icon_color);
        item.icon_text.clone_from(&self.icon_text);
        item.icon_text_color.clone_from(&self.icon_text_color);
    }

    pub fn writes_direct_snapshot(&self) -> bool {
        self.is_web || self.is_special
    }

    pub fn record_drag_out_source(&self, item: &mut SnapshotIconItem) {
        item.drag_out_source = if self.source_path.is_absolute() && !self.writes_direct_snapshot() {
            self.source_path.to_string_lossy().into_owned()
        } else {
            String::new()
        };
    }
}

fn normalized_local_value(is_web: bool, value: &str) -> String {
    if is_web {
        String::new()
    } else {
        value.trim().to_string()
    }
}

fn validate_paths(
    working_directory: &str,
    custom_icon_path: &str,
    has_generated_custom_icon: bool,
) -> Result<(), String> {
    if !working_directory.is_empty() && !Path::new(working_directory).is_dir() {
        return Err("Working directory does not exist or is not a folder".to_string());
    }
    if !custom_icon_path.is_empty()
        && !Path::new(custom_icon_path).is_file()
        && !has_generated_custom_icon
    {
        return Err("Custom icon path does not exist or is not a file".to_string());
    }
    Ok(())
}

fn scanned_item(
    source_path: &Path,
    is_web: bool,
    is_special: bool,
    display_name: &str,
    target_path_text: &str,
) -> Result<ScannedDesktopItem, String> {
    if is_web {
        return Ok(ScannedDesktopItem {
            name: display_name.to_string(),
            path: target_path_text.to_string(),
            target_path: target_path_text.to_string(),
            item_type: "website".to_string(),
        });
    }
    if is_special {
        return Ok(ScannedDesktopItem {
            name: display_name.to_string(),
            path: target_path_text.to_string(),
            target_path: target_path_text.to_string(),
            item_type: "special".to_string(),
        });
    }
    build_scanned_item_from_path(source_path)
        .ok_or_else(|| "Target path does not exist or is not supported".to_string())
}

pub(super) fn has_duplicate_entry(
    snapshot: &IconSnapshot,
    excluded_id: Option<&str>,
    entry: &NormalizedIconEntry,
) -> bool {
    let target_identity = import_identity_key(&entry.scanned_item);
    snapshot.icons.iter().any(|item| {
        excluded_id != Some(item.id.as_str())
            && matches_launch_identity(item, entry, &target_identity)
    })
}

pub(super) fn preserves_launch_identity(
    item: &SnapshotIconItem,
    entry: &NormalizedIconEntry,
) -> bool {
    matches_launch_identity(item, entry, &import_identity_key(&entry.scanned_item))
}

fn matches_launch_identity(
    item: &SnapshotIconItem,
    entry: &NormalizedIconEntry,
    target: &str,
) -> bool {
    let item_target = if item.target_path.trim().is_empty() {
        item.path.trim()
    } else {
        item.target_path.trim()
    };
    item_target.eq_ignore_ascii_case(target)
        && item.launch_arguments.trim() == entry.launch_arguments
        && item
            .working_directory
            .trim()
            .eq_ignore_ascii_case(&entry.working_directory)
}

pub(super) fn create_managed_shortcut(
    entry_dir: &Path,
    entry: &NormalizedIconEntry,
) -> Result<PathBuf, String> {
    let destination_path = build_import_file_path(entry_dir, &entry.source_path);
    if entry.scanned_item.item_type == "shortcut" && has_extension(&entry.source_path, "lnk") {
        std::fs::copy(&entry.source_path, &destination_path).map_err(|error| {
            format!(
                "Failed to copy shortcut {:?} to {:?}: {}",
                entry.source_path, destination_path, error
            )
        })?;
        if let Err(error) = update_shortcut_launch_options_windows(
            &destination_path,
            &entry.launch_arguments,
            &entry.working_directory,
        ) {
            let _ = std::fs::remove_file(&destination_path);
            return Err(error);
        }
    } else {
        create_shortcut_windows(
            &destination_path,
            &entry.source_path.to_string_lossy(),
            &entry.launch_arguments,
            &entry.working_directory,
        )?;
    }
    Ok(destination_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::icons::catalog_windows::item::scan_managed_shortcut;

    fn create_input() -> CreateIconEntryInput {
        CreateIconEntryInput {
            display_name: "Example".to_string(),
            target_path: "https://example.com".to_string(),
            launch_arguments: "--ignored".to_string(),
            working_directory: "C:\\ignored".to_string(),
            custom_icon_path: String::new(),
            website_icon_base64: String::new(),
            generated_icon_base64: String::new(),
            icon_source: "target".to_string(),
            icon_color: "none".to_string(),
            icon_text: String::new(),
            icon_text_color: String::new(),
            origin: String::new(),
            move_source_file: false,
            source_move_confirmed: false,
            source_move_confirmation_reason: String::new(),
            source_move_destination: String::new(),
        }
    }

    fn duplicate_snapshot_item(name: &str, target: &str, arguments: &str) -> SnapshotIconItem {
        serde_json::from_value(serde_json::json!({
            "id": "existing-id", "key": "existing-key", "name": name,
            "path": "C:\\Library\\shortcut.lnk", "target_path": target,
            "item_type": "shortcut", "launch_arguments": arguments
        }))
        .unwrap()
    }

    fn update_input() -> UpdateIconEntryInput {
        let input = create_input();
        UpdateIconEntryInput {
            id: "entry-id".to_string(),
            display_name: input.display_name,
            target_path: input.target_path,
            origin: input.origin,
            launch_arguments: input.launch_arguments,
            working_directory: input.working_directory,
            custom_icon_path: input.custom_icon_path,
            website_icon_base64: input.website_icon_base64,
            generated_icon_base64: input.generated_icon_base64,
            icon_source: input.icon_source,
            icon_color: input.icon_color,
            icon_text: input.icon_text,
            icon_text_color: input.icon_text_color,
        }
    }

    #[test]
    fn dot_prefixed_folder_can_be_added_read_back_and_edited() {
        let fixture = crate::imported_files::tests::TestDirectory::new("dot-folder-entry");
        let folder = fixture.0.join(".claude");
        let entry_dir = fixture.0.join("icon-library-entries");
        std::fs::create_dir(&folder).unwrap();
        std::fs::create_dir(&entry_dir).unwrap();
        let mut input = create_input();
        input.target_path = folder.to_string_lossy().into_owned();
        input.display_name = ".claude".into();
        input.working_directory.clear();
        input.launch_arguments.clear();

        let entry = NormalizedIconEntry::from_create(&input).unwrap();
        assert_eq!(entry.scanned_item.item_type, "folder");
        assert_eq!(entry.scanned_item.name, ".claude");
        let shortcut = create_managed_shortcut(&entry_dir, &entry).unwrap();
        let scanned = scan_managed_shortcut(&shortcut).unwrap();
        assert_eq!(scanned.item_type, "shortcut");
        assert_eq!(scanned.name, ".claude");
        assert_eq!(
            std::fs::canonicalize(&scanned.target_path).unwrap(),
            std::fs::canonicalize(&folder).unwrap()
        );
        let mut update = update_input();
        update.target_path = scanned.target_path;
        update.working_directory.clear();
        update.launch_arguments.clear();
        let edited = NormalizedIconEntry::from_update(&update).unwrap();
        assert_eq!(edited.scanned_item.item_type, "folder");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn folder_with_a_shortcut_suffix_gets_a_separate_link_without_replacing_an_entry() {
        let fixture = crate::imported_files::tests::TestDirectory::new("dot-folder-collision");
        let folder = fixture.0.join(".project.lnk");
        std::fs::create_dir(&folder).unwrap();
        let input = serde_json::from_value(serde_json::json!({
            "displayName": ".project.lnk", "targetPath": folder
        }))
        .unwrap();
        let entry = NormalizedIconEntry::from_create(&input).unwrap();
        let shortcut = create_managed_shortcut(&fixture.0, &entry).unwrap();
        assert!(folder.is_dir());
        assert_eq!(shortcut, fixture.0.join(".project (1).lnk"));
        let scanned = scan_managed_shortcut(&shortcut).unwrap();
        assert_eq!(
            std::fs::canonicalize(scanned.target_path).unwrap(),
            std::fs::canonicalize(folder).unwrap()
        );
    }

    #[test]
    fn missing_folders_dot_files_and_desktop_metadata_are_not_import_targets() {
        let fixture = crate::imported_files::tests::TestDirectory::new("invalid-entry");
        assert!(build_scanned_item_from_path(&fixture.0.join(".missing")).is_none());
        for name in [".env", ".hidden.lnk", "Desktop.INI"] {
            let path = fixture.0.join(name);
            std::fs::write(&path, b"fixture").unwrap();
            assert!(build_scanned_item_from_path(&path).is_none(), "{name}");
        }
    }

    #[test]
    fn website_entries_clear_local_launch_options() {
        let entry = NormalizedIconEntry::from_create(&create_input()).unwrap();

        assert!(entry.is_web);
        assert_eq!(entry.scanned_item.target_path, "https://example.com/");
        assert!(entry.launch_arguments.is_empty());
        assert!(entry.working_directory.is_empty());
    }

    #[test]
    fn duplicate_entry_uses_target_and_launch_identity_not_display_name() {
        let snapshot = IconSnapshot {
            version: 1,
            icons: vec![duplicate_snapshot_item(
                "A different title",
                "https://example.com/",
                "",
            )],
        };
        let entry = NormalizedIconEntry::from_create(&create_input()).unwrap();
        assert!(has_duplicate_entry(&snapshot, None, &entry));

        let snapshot = IconSnapshot {
            version: 1,
            icons: vec![duplicate_snapshot_item(
                "Example",
                "https://example.com/",
                "--other",
            )],
        };
        assert!(!has_duplicate_entry(&snapshot, None, &entry));
    }

    #[test]
    fn create_and_update_preserve_custom_icon_color_metadata() {
        let mut create = create_input();
        create.icon_color = " #A1B2C3 ".to_string();
        let created = NormalizedIconEntry::from_create(&create).unwrap();
        assert_eq!(created.icon_color, "#a1b2c3");

        let mut update = update_input();
        update.icon_color = "#D4E5F6".to_string();
        let updated = NormalizedIconEntry::from_update(&update).unwrap();
        assert_eq!(updated.icon_color, "#d4e5f6");
    }

    #[test]
    fn text_icon_color_survives_create_update_and_snapshot_roundtrip() {
        for color in ["black", "white"] {
            let mut create = create_input();
            create.icon_source = "text".to_string();
            create.icon_text_color = format!(" {color} ");
            let created = NormalizedIconEntry::from_create(&create).unwrap();
            assert_eq!(created.icon_text_color, color);

            let mut update = update_input();
            update.icon_source = "text".to_string();
            update.icon_text_color = color.to_string();
            let updated = NormalizedIconEntry::from_update(&update).unwrap();
            assert_eq!(updated.icon_text_color, color);

            let mut item: SnapshotIconItem = serde_json::from_value(serde_json::json!({
                "id": "text-id", "key": "text-key", "name": "Example",
                "path": "https://example.com/", "target_path": "https://example.com/",
                "item_type": "website"
            }))
            .unwrap();
            assert!(item.icon_text_color.is_empty());
            updated.apply_metadata(&mut item);
            let restored: SnapshotIconItem =
                serde_json::from_str(&serde_json::to_string(&item).unwrap()).unwrap();
            assert_eq!(restored.icon_text_color, color);
        }
    }

    #[test]
    fn text_icon_color_accepts_legacy_inputs_and_clears_invalid_or_raster_colors() {
        let mut input: CreateIconEntryInput = serde_json::from_value(serde_json::json!({
            "displayName": "Example", "targetPath": "https://example.com/", "iconSource": "text"
        }))
        .unwrap();
        assert!(NormalizedIconEntry::from_create(&input)
            .unwrap()
            .icon_text_color
            .is_empty());
        for value in ["", "red", "#ffffff"] {
            input.icon_text_color = value.to_string();
            assert!(NormalizedIconEntry::from_create(&input)
                .unwrap()
                .icon_text_color
                .is_empty());
        }
        input.icon_source = "target".to_string();
        input.icon_text_color = "white".to_string();
        assert!(NormalizedIconEntry::from_create(&input)
            .unwrap()
            .icon_text_color
            .is_empty());
        let update: UpdateIconEntryInput = serde_json::from_value(serde_json::json!({
            "id": "text-id", "displayName": "Example", "targetPath": "https://example.com/",
            "iconSource": "text", "iconTextColor": "white"
        }))
        .unwrap();
        assert_eq!(
            NormalizedIconEntry::from_update(&update)
                .unwrap()
                .icon_text_color,
            "white"
        );
    }

    #[test]
    fn shell_namespace_entries_keep_display_name_and_clear_local_launch_options() {
        let mut input = create_input();
        input.display_name = "回收站".to_string();
        input.target_path = "::{645FF040-5081-101B-9F08-00AA002F954E}".to_string();
        input.launch_arguments = "--ignored".to_string();
        input.working_directory = "C:\\ignored".to_string();

        let entry = NormalizedIconEntry::from_create(&input).unwrap();

        assert!(entry.is_special);
        assert!(!entry.is_web);
        assert!(entry.writes_direct_snapshot());
        assert_eq!(entry.scanned_item.name, "回收站");
        assert_eq!(entry.scanned_item.item_type, "special");
        assert!(entry.launch_arguments.is_empty());
        assert!(entry.working_directory.is_empty());
    }

    #[test]
    fn create_rejects_missing_custom_icon_even_with_generated_data() {
        let mut input = create_input();
        input.custom_icon_path = "Z:\\missing\\custom.ico".to_string();
        input.generated_icon_base64 = "data:image/png;base64,AA==".to_string();
        input.icon_source = "custom".to_string();

        let error = NormalizedIconEntry::from_create(&input).unwrap_err();
        assert_eq!(error, "Custom icon path does not exist or is not a file");
    }

    #[test]
    fn update_accepts_generated_custom_icon_when_source_path_is_missing() {
        let mut input = update_input();
        input.custom_icon_path = "Z:\\missing\\custom.ico".to_string();
        input.generated_icon_base64 = "data:image/png;base64,AA==".to_string();
        input.icon_source = "custom".to_string();

        let entry = NormalizedIconEntry::from_update(&input).unwrap();
        assert_eq!(entry.icon_source, "custom");
    }
}
