use super::models::{
    CreateIconEntryInput, IconLibraryDelta, IconManagerItem, IconMutationTarget, IconRenameResult,
    ImportDroppedPathsResult, InvalidIconEntry, ScannedInstalledApp, SnapshotIconItem,
    UpdateIconEntryInput,
};
use super::search_cache;

#[cfg(windows)]
use super::catalog_windows;
#[cfg(windows)]
use super::platform_windows::launch_app_windows;

macro_rules! platform_result {
    ($app_handle:ident, $value:ident, $operation:ident) => {{
        #[cfg(windows)]
        {
            catalog_windows::operations::$operation(&$app_handle, &$value)
        }
        #[cfg(not(windows))]
        {
            let _ = $app_handle;
            let _ = $value;
            Err("Not supported on this platform".to_string())
        }
    }};
}

pub fn get_icons(
    app_handle: tauri::AppHandle,
    (icon_size, scale): (i32, f64),
    revision: Option<String>,
    only_if_changed: Option<bool>,
    managed_versions: Option<serde_json::Value>,
) -> Result<Option<IconLibraryDelta>, String> {
    #[cfg(windows)]
    return catalog_windows::operations::icon_delta(
        &app_handle,
        catalog_windows::preview::display_size(icon_size, scale),
        revision.as_deref(),
        only_if_changed,
        managed_versions,
    );
    #[cfg(not(windows))]
    {
        let _ = (
            app_handle,
            icon_size,
            scale,
            revision,
            only_if_changed,
            managed_versions,
        );
        Err("Unsupported platform".into())
    }
}

pub(crate) fn visible_icon_entries(
    app: &tauri::AppHandle,
) -> Result<Vec<SnapshotIconItem>, String> {
    #[cfg(windows)]
    return catalog_windows::operations::visible_icon_entries(app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

pub fn get_icon_edit_source(
    app_handle: tauri::AppHandle,
    id: &str,
    hidden: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::get_icon_edit_source(&app_handle, id, hidden)
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, id, hidden);
        Err("Not supported on this platform".to_string())
    }
}

pub fn get_icon_manager_items(
    app_handle: tauri::AppHandle,
    icon_size: i32,
    scale: f64,
    hidden: bool,
    audit_ids: Option<Vec<String>>,
) -> Result<Vec<IconManagerItem>, String> {
    #[cfg(windows)]
    return catalog_windows::operations::get_all_icon_manager_items_windows(
        &app_handle,
        catalog_windows::preview::display_size(icon_size, scale),
        hidden,
        audit_ids,
    );
    #[cfg(not(windows))]
    {
        let _ = (app_handle, icon_size, scale, hidden);
        if audit_ids.is_some() {
            return Err("Icon audit unavailable".into());
        }
        Ok(Vec::new())
    }
}

pub fn hide_icons(
    app_handle: tauri::AppHandle,
    targets: Vec<IconMutationTarget>,
) -> Result<usize, String> {
    platform_result!(app_handle, targets, hide_icons_windows)
}

pub fn unhide_icons(
    app_handle: tauri::AppHandle,
    targets: Vec<IconMutationTarget>,
) -> Result<usize, String> {
    platform_result!(app_handle, targets, unhide_icons_windows)
}

pub fn delete_icons(
    app_handle: tauri::AppHandle,
    targets: Vec<IconMutationTarget>,
    preserve_source_files: bool,
    grant: &crate::hidden_icons::EditAccess<'_>,
    guard: super::deletion::Guard,
) -> Result<usize, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::delete_icons_windows(
            &app_handle,
            &targets,
            preserve_source_files,
            grant,
            guard,
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, targets, preserve_source_files, grant, guard);
        Err("Not supported on this platform".to_string())
    }
}

pub fn scan_invalid_icons(
    app_handle: tauri::AppHandle,
    audit_ids: Option<Vec<String>>,
) -> Result<Vec<InvalidIconEntry>, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::scan_invalid_icons_windows(&app_handle, audit_ids)
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, audit_ids);
        Err("Not supported on this platform".to_string())
    }
}

#[cfg(windows)]
pub(crate) fn validate_icon_path(
    app_handle: &tauri::AppHandle,
    path: &str,
    icon_id: Option<&str>,
) -> Result<(), String> {
    catalog_windows::operations::validate_icon_path_for_launch_windows(app_handle, path, icon_id)
}

pub fn launch_app(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        validate_icon_path(&app_handle, &path, None)?;
        launch_app_windows(&path)
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, path);
        Err("Not supported on this platform".to_string())
    }
}

pub fn get_path_icon_base64(path: &str, icon_size: i32) -> String {
    #[cfg(windows)]
    {
        catalog_windows::get_path_icon_base64_windows(path, icon_size)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        let _ = icon_size;
        String::new()
    }
}

pub fn get_search_result_icons(
    requests: &[(String, bool)],
    icon_size: i32,
) -> Vec<(String, String)> {
    search_cache::get_search_result_icons(requests, icon_size)
}

pub fn get_custom_icon_source(path: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::get_custom_icon_source(path)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("Not supported on this platform".to_string())
    }
}

pub fn import_dropped_paths(
    app_handle: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<ImportDroppedPathsResult, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::import_dropped_paths_windows(&app_handle, paths)
    }
    #[cfg(not(windows))]
    {
        let _ = app_handle;
        let _ = paths;
        Err("Not supported on this platform".to_string())
    }
}

pub fn create_icon_entry(
    app_handle: tauri::AppHandle,
    input: CreateIconEntryInput,
    expected: Option<String>,
    receipt: &mut Option<(String, String, String)>,
) -> Result<ImportDroppedPathsResult, crate::imported_files::ImportError> {
    #[cfg(windows)]
    {
        catalog_windows::operations::create_icon_entry_windows(
            &app_handle,
            input,
            expected.as_deref(),
            receipt,
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, input, expected, receipt);
        Err("Not supported on this platform".into())
    }
}

pub fn update_icon_entry(
    app_handle: tauri::AppHandle,
    input: UpdateIconEntryInput,
    scope: &crate::hidden_icons::EditAccess<'_>,
    expected: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::update_icon_entry_windows(
            &app_handle,
            input,
            scope,
            expected.as_deref(),
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, input, scope, expected);
        Err("Not supported on this platform".to_string())
    }
}

pub fn rename_icon_entry(
    app_handle: tauri::AppHandle,
    id: &str,
    name: &str,
    scope: &crate::hidden_icons::EditAccess<'_>,
) -> Result<Vec<IconRenameResult>, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::rename_icon_entry_windows(&app_handle, id, name, scope)
    }
    #[cfg(not(windows))]
    {
        let _ = (app_handle, id, name, scope);
        Err("Not supported on this platform".to_string())
    }
}

/// 「快捷导入」：扫描已安装应用并标注与图标库的重复关系。
pub fn scan_installed_apps(app_handle: tauri::AppHandle) -> Vec<ScannedInstalledApp> {
    #[cfg(windows)]
    {
        catalog_windows::app_import::scan_installed_apps_windows(&app_handle)
    }
    #[cfg(not(windows))]
    {
        let _ = app_handle;
        Vec::new()
    }
}

/// 「快捷导入」：批量创建图标条目。
pub fn import_app_entries(
    app_handle: tauri::AppHandle,
    entries: Vec<CreateIconEntryInput>,
) -> Result<ImportDroppedPathsResult, String> {
    #[cfg(windows)]
    {
        catalog_windows::operations::create_icon_entries_windows(&app_handle, entries)
    }
    #[cfg(not(windows))]
    {
        let _ = app_handle;
        let _ = entries;
        Err("Not supported on this platform".to_string())
    }
}
