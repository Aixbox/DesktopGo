use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub(crate) const ICON_SOURCE_DESKTOP: &str = "desktop";
pub(crate) const ICON_SOURCE_CUSTOMAPP: &str = "customapp";

/// 图标来源标记的默认值：历史条目一律视为导入。
pub(crate) fn default_icon_origin() -> String {
    "import".to_string()
}

#[derive(Debug, Clone, Serialize, Hash)]
pub struct DesktopIcon {
    pub id: String,
    pub name: String,
    pub path: String,
    pub shell_path: String,
    pub drag_out_kind: Option<DragOutKind>,
    pub target_path: String,
    pub is_direct_shortcut: bool,
    pub launch_arguments: String,
    pub working_directory: String,
    pub custom_icon_path: String,
    pub icon_base64: String,
    pub icon_source: String,
    pub icon_color: String,
    pub icon_text: String,
    pub icon_text_color: String,
    pub item_type: String,
    pub origin: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IconManagerItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub shell_path: String,
    pub target_path: String,
    pub is_direct_shortcut: bool,
    pub launch_arguments: String,
    pub working_directory: String,
    pub custom_icon_path: String,
    pub icon_base64: String,
    pub icon_source: String,
    pub icon_color: String,
    pub icon_text: String,
    pub icon_text_color: String,
    pub item_type: String,
    pub origin: String,
    pub hidden: bool,
}

#[derive(Deserialize)]
pub struct RunningAppEntry {
    pub id: String,
    pub path: String,
    pub target_path: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunningAppState {
    Background,
    Foreground,
}

pub type RunningAppStates = BTreeMap<String, RunningAppState>;

#[derive(Serialize)]
pub struct RunningAppUpdate {
    pub revision: String,
    pub states: RunningAppStates,
    pub covered: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvalidIconEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub target_path: String,
    pub reason: String,
    pub hidden: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct IconMutationTarget {
    pub id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Hash)]
#[serde(rename_all = "snake_case")]
pub enum DragOutKind {
    File,
    Shortcut,
}

#[derive(Serialize)]
pub struct IconLibraryDelta {
    /// Only for full reads. Independent of thumbnail size and the incremental read cache.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub managed_versions: Option<std::collections::BTreeMap<String, String>>,
    pub revision: String,
    pub order: Vec<String>,
    pub changed: Vec<DesktopIcon>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DragOutIconResult {
    Cancelled,
    Reentered([i32; 2]),
    Retained,
    Moved,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct DragOutAnchor {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IconRenameResult {
    pub id: String,
    pub name: String,
    pub old_path: String,
    pub path: String,
    pub target_path: String,
    pub shell_path: String,
    pub working_directory: String,
    pub item_type: String,
    pub refresh_icon: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct LegacySnapshotIconPaths {
    #[serde(default)]
    pub(crate) master: String,
    #[serde(default)]
    pub(crate) small: String,
    #[serde(default)]
    pub(crate) medium: String,
    #[serde(default)]
    pub(crate) large: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct SnapshotIconItem {
    pub(crate) id: String,
    pub(crate) key: String,
    #[serde(default)]
    pub(crate) display_order: u64,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) target_path: String,
    /// Original filesystem entry, before shortcut target resolution.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) drag_out_source: String,
    #[serde(default)]
    pub(crate) launch_arguments: String,
    #[serde(default)]
    pub(crate) working_directory: String,
    #[serde(default)]
    pub(crate) custom_icon_path: String,
    #[serde(default)]
    pub(crate) icon_source: String,
    #[serde(default)]
    pub(crate) icon_color: String,
    #[serde(default)]
    pub(crate) icon_text: String,
    #[serde(default)]
    pub(crate) icon_text_color: String,
    pub(crate) item_type: String,
    #[serde(default = "default_icon_origin")]
    pub(crate) origin: String,
    #[serde(default)]
    pub(crate) hidden: bool,
    #[serde(default)]
    pub(crate) icon: String,
    #[serde(default)]
    pub(crate) automatic_target_icon_cache: bool,
    #[serde(default)]
    pub(crate) automatic_target_icon_cache_version: u32,
    #[serde(default, rename = "icons", skip_serializing_if = "Option::is_none")]
    pub(crate) legacy_icons: Option<LegacySnapshotIconPaths>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct IconSnapshot {
    pub(crate) version: u32,
    pub(crate) icons: Vec<SnapshotIconItem>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateIconEntryInput {
    pub display_name: String,
    pub target_path: String,
    /// 图标来源标记：new = 应用内"新建"创建；import = 导入（默认）。
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub launch_arguments: String,
    #[serde(default)]
    pub working_directory: String,
    #[serde(default)]
    pub custom_icon_path: String,
    #[serde(default)]
    pub website_icon_base64: String,
    #[serde(default)]
    pub generated_icon_base64: String,
    #[serde(default)]
    pub icon_source: String,
    #[serde(default)]
    pub icon_color: String,
    #[serde(default)]
    pub icon_text: String,
    #[serde(default)]
    pub icon_text_color: String,
    #[serde(default)]
    pub move_source_file: bool,
    #[serde(default)]
    pub source_move_confirmed: bool,
    #[serde(default)]
    pub source_move_confirmation_reason: String,
    #[serde(default)]
    pub source_move_destination: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateIconEntryInput {
    pub id: String,
    pub display_name: String,
    pub target_path: String,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub launch_arguments: String,
    #[serde(default)]
    pub working_directory: String,
    #[serde(default)]
    pub custom_icon_path: String,
    #[serde(default)]
    pub website_icon_base64: String,
    #[serde(default)]
    pub generated_icon_base64: String,
    #[serde(default)]
    pub icon_source: String,
    #[serde(default)]
    pub icon_color: String,
    #[serde(default)]
    pub icon_text: String,
    #[serde(default)]
    pub icon_text_color: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebsiteIconResult {
    pub url: String,
    pub title: String,
    pub icon_base64: String,
    pub icons: Vec<String>,
}

/// 「快捷导入」扫描到的单个已安装应用。
///
/// `source_path` 是导入时传给 `create_icon_entry` 的入口路径：lnk/url 用快捷方式
/// 文件本身（导入时按现有逻辑复制入口），exe 用可执行文件路径（导入时创建指向它的
/// 托管快捷方式）。`target_path` 只用于展示。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedInstalledApp {
    pub source_path: String,
    pub display_name: String,
    pub target_path: String,
    pub item_type: String,
    /// 扫描来源的人类可读标签（开始菜单、桌面、注册表……）。
    pub source_label: String,
    /// new / possible_duplicate / exact_duplicate。
    pub status: String,
    /// 是否为系统自带工具（管理工具、辅助功能、Windows Kits 等目录里的条目，
    /// 或解析目标位于 %SystemRoot% 下的组件）：快捷导入弹窗默认隐藏这类条目，
    /// 用户可通过「显示系统工具」开关查看并自行决定是否导入。
    pub system_tool: bool,
    /// 因跨来源身份键去重并入本条目的其他来源条目：来源标签 → 条目数。
    /// 空即没有条目被并入；用于向用户解释「某来源的条目为什么变少」。
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub merged_sources: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportDroppedPathsResult {
    pub(crate) imported_count: usize,
    pub(crate) duplicate_count: usize,
    pub(crate) invalid_count: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct ScannedDesktopItem {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) target_path: String,
    pub(crate) item_type: String,
}

#[cfg(test)]
mod tests {
    use super::{LegacySnapshotIconPaths, SnapshotIconItem};

    #[test]
    fn legacy_icon_paths_default_to_no_master() {
        let paths: LegacySnapshotIconPaths = serde_json::from_str(
            r#"{"small":"small.png","medium":"medium.png","large":"large.png"}"#,
        )
        .expect("legacy icon paths should deserialize");

        assert!(paths.master.is_empty());
    }

    #[test]
    fn legacy_snapshot_items_do_not_opt_into_automatic_cache_refresh() {
        let item: SnapshotIconItem = serde_json::from_str(
            r#"{
                "id":"legacy-id",
                "key":"legacy-key",
                "name":"Legacy",
                "path":"C:\\Legacy\\legacy.lnk",
                "target_path":"C:\\Legacy\\legacy.exe",
                "item_type":"shortcut",
                "icon":"icons/library/legacy-id.img"
            }"#,
        )
        .expect("legacy snapshots should deserialize");

        assert!(!item.automatic_target_icon_cache);
        assert_eq!(item.automatic_target_icon_cache_version, 0);
    }
}
