#[cfg(windows)]
mod catalog_windows;
pub(crate) mod deletion;
mod image_data;
mod models;
#[cfg(windows)]
mod platform_windows;
mod search_cache;
mod search_icon_plan;
mod service;
#[cfg(windows)]
mod shell_icon_windows;
mod url_shortcut;
mod website;

/// 「无快捷方式」的注册应用来源（App Paths + 商店应用）。最佳匹配目录表
/// （`crate::launcher_catalog`）复用这份清单，目录清单扫不到的应用从这里补。
pub(crate) use catalog_windows::app_import::{collect_registered_app_candidates, ScannedCandidate};
#[cfg(windows)]
pub(crate) use catalog_windows::operation_log;
#[cfg(windows)]
pub(crate) use catalog_windows::operations::{
    drag_out_icon, import_pasted_files, manual_snapshot, with_search_visibility,
};
#[cfg(windows)]
pub(crate) use catalog_windows::preview::{protocol as preview_protocol, remove_derivatives};
#[cfg(windows)]
pub(crate) use catalog_windows::shell_entry::icon_file_path;
#[cfg(windows)]
pub(crate) use catalog_windows::{automation, library_busy, lock_icon_library_for_edit};
pub(crate) use models::IconSnapshot;
#[cfg(windows)]
pub(crate) use platform_windows::create_shortcut_windows;
pub(crate) use service::visible_icon_entries;

#[cfg(all(test, windows))]
pub(crate) fn create_shortcut_for_drag_out_test(
    path: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), String> {
    platform_windows::create_shortcut_windows(path, &target.to_string_lossy(), "", "")
}
pub use models::{
    CreateIconEntryInput, IconMutationTarget, IconRenameResult, UpdateIconEntryInput,
};
pub use models::{
    DragOutAnchor, DragOutIconResult, IconLibraryDelta, IconManagerItem, ImportDroppedPathsResult,
    InvalidIconEntry, RunningAppEntry, RunningAppState, RunningAppStates, RunningAppUpdate,
    ScannedInstalledApp, WebsiteIconResult,
};
/// `.lnk` 目标解析。图标提取之外，`crate::shortcut_target` 也要用它做搜索去重。
#[cfg(windows)]
pub(crate) use platform_windows::resolve_lnk;
pub(crate) use search_icon_plan::normalize_special_shell_path;
#[cfg(windows)]
pub(crate) use search_icon_plan::uwp_aumid_from_path;
#[cfg(windows)]
pub(crate) use service::validate_icon_path;
pub use service::{
    create_icon_entry, delete_icons, get_custom_icon_source, get_icon_edit_source,
    get_icon_manager_items, get_icons, get_path_icon_base64, get_search_result_icons, hide_icons,
    import_app_entries, import_dropped_paths, launch_app, rename_icon_entry, scan_installed_apps,
    scan_invalid_icons, unhide_icons, update_icon_entry,
};
pub use website::{extract_website_icon, optimize_icon_data_uri};
