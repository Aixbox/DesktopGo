use crate::icons::{
    self, CreateIconEntryInput, IconLibraryDelta, IconManagerItem, IconMutationTarget,
    ImportDroppedPathsResult, ScannedInstalledApp, WebsiteIconResult,
};

#[tauri::command]
pub async fn get_icons(
    window: tauri::Window,
    icon_size: i32,
    revision: Option<String>,
    only_if_changed: Option<bool>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<IconLibraryDelta>, String> {
    use tauri::Manager;
    let tauri::ipc::InvokeBody::Json(serde_json::Value::Object(payload)) = request.body() else {
        return Err("entry-conflict".into());
    };
    if let Some(value) = payload.get("manualSnapshot") {
        #[cfg(windows)]
        {
            let batch: icons::deletion::Batch =
                serde_json::from_value(value.clone()).map_err(|_| "entry-conflict")?;
            let access = payload
                .get("access")
                .map(|v| v.as_str().map(str::to_owned).ok_or("entry-conflict"))
                .transpose()?;
            if !payload
                .keys()
                .all(|k| matches!(k.as_str(), "manualSnapshot" | "iconSize" | "access"))
            {
                return Err("entry-conflict".into());
            }
            batch.authorize(window.label(), access.is_some())?;
            return tauri::async_runtime::spawn_blocking(move || {
                let grant = crate::hidden_icons::EditAccess::new(&window, access.as_deref());
                icons::manual_snapshot(window.app_handle(), &batch, &grant).map(Some)
            })
            .await
            .map_err(|_| "entry-conflict")?;
        }
        #[cfg(not(windows))]
        return Err("entry-conflict".into());
    }
    if !payload.keys().all(|key| {
        matches!(
            key.as_str(),
            "iconSize" | "revision" | "onlyIfChanged" | "managedVersions"
        )
    }) {
        return Err("entry-conflict".into());
    }
    let managed_versions = payload.get("managedVersions").cloned();
    let app_handle = window.app_handle().clone();
    let scale = window.scale_factor().unwrap_or(1.0);
    tauri::async_runtime::spawn_blocking(move || {
        icons::get_icons(
            app_handle,
            (icon_size, scale),
            revision,
            only_if_changed,
            managed_versions,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_icon_count(app_handle: tauri::AppHandle) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        icons::visible_icon_entries(&app_handle).map(|icons| icons.len())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn drag_out_icon(
    window: tauri::WebviewWindow,
    id: String,
    anchor: Option<icons::DragOutAnchor>,
) -> Result<icons::DragOutIconResult, String> {
    #[cfg(windows)]
    return icons::drag_out_icon(window, id, anchor).await;
    #[cfg(not(windows))]
    {
        let _ = (window, id, anchor);
        Err("File drag-out requires Windows".into())
    }
}

#[tauri::command]
pub fn icon_drag_out_threshold(window: tauri::WebviewWindow) -> Result<[f64; 2], String> {
    #[cfg(windows)]
    return crate::windows_drag_out::boundary::threshold(&window);
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("File drag-out requires Windows".into())
    }
}

#[tauri::command]
pub fn register_icon_drag_out_watch(
    window: tauri::WebviewWindow,
    icon_id: String,
    pointer_id: i32,
    token: String,
    resumed: Option<bool>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        if window.label() != "main" {
            return Err("Drag from the DesktopGo launchpad".into());
        }
        crate::windows_drag_out::boundary::register(
            window,
            crate::windows_drag_out::boundary::Candidate {
                icon_id,
                pointer_id,
                token,
            },
            resumed.unwrap_or(false),
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (window, icon_id, pointer_id, token, resumed);
        Err("File drag-out requires Windows".into())
    }
}

#[tauri::command]
pub fn cancel_icon_drag_out_watch(token: String) {
    #[cfg(windows)]
    crate::windows_drag_out::boundary::cancel(&token);
    #[cfg(not(windows))]
    let _ = token;
}

// Tauri's Option<Vec<_>> treats explicit null like omission. Only the original
// UI payloads may fall through to an unscoped (possibly migrating) query.
fn audit_scope(
    body: &tauri::ipc::InvokeBody,
    legacy_keys: &[&str],
) -> Result<Option<Vec<String>>, String> {
    const INVALID: &str = "Invalid icon audit scope";
    let tauri::ipc::InvokeBody::Json(serde_json::Value::Object(payload)) = body else {
        return Err(INVALID.into());
    };
    if !payload
        .keys()
        .all(|k| k == "auditIds" || legacy_keys.contains(&k.as_str()))
    {
        return Err(INVALID.into());
    }
    payload
        .get("auditIds")
        .map(|value| serde_json::from_value(value.clone()).map_err(|_| INVALID.to_owned()))
        .transpose()
}

#[cfg(test)]
#[test]
fn audit_scope_only_omission_uses_legacy_ui() {
    use serde_json::json;
    use tauri::ipc::InvokeBody::Json;
    assert_eq!(audit_scope(&Json(json!({})), &[]), Ok(None));
    assert_eq!(
        audit_scope(
            &Json(json!({"iconSize":48,"access":"token"})),
            &["iconSize", "access"]
        ),
        Ok(None)
    );
    assert_eq!(
        audit_scope(&Json(json!({"auditIds":[]})), &[]),
        Ok(Some(vec![]))
    );
    for payload in [
        json!({"auditIds":null}),
        json!({"audit_ids":[]}),
        json!({"auditIds":[1]}),
    ] {
        assert!(audit_scope(&Json(payload), &[]).is_err());
    }
}

#[tauri::command]
pub async fn get_icon_manager_items(
    window: tauri::Window,
    app_handle: tauri::AppHandle,
    icon_size: i32,
    access: Option<String>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<IconManagerItem>, String> {
    let audit_ids = audit_scope(request.body(), &["iconSize", "access"])?;
    if access.is_some() && audit_ids.is_some() {
        return Err("Icon audit is visible-only".into());
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(token) = &access {
            crate::hidden_icons::check(&window, token)?;
        }
        let items = icons::get_icon_manager_items(
            app_handle,
            icon_size,
            scale,
            access.is_some(),
            audit_ids,
        )?;
        if let Some(token) = &access {
            crate::hidden_icons::check(&window, token)?;
        }
        Ok(items)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_icon_edit_source(
    window: tauri::Window,
    app_handle: tauri::AppHandle,
    id: String,
    access: Option<String>,
) -> Result<String, String> {
    let scope = crate::hidden_icons::EditAccess::new(&window, access.as_deref());
    scope.check()?;
    let source = icons::get_icon_edit_source(app_handle, &id, scope.hidden())?;
    scope.check()?;
    Ok(source)
}

#[tauri::command]
pub fn hide_icons(
    app_handle: tauri::AppHandle,
    targets: Vec<IconMutationTarget>,
) -> Result<usize, String> {
    crate::hidden_icons::require_password(&app_handle)?;
    let count = icons::hide_icons(app_handle.clone(), targets)?;
    notify_visibility_change(&app_handle, count);
    Ok(count)
}

#[tauri::command]
pub fn unhide_icons(
    window: tauri::Window,
    app_handle: tauri::AppHandle,
    targets: Vec<IconMutationTarget>,
    access: String,
) -> Result<usize, String> {
    crate::hidden_icons::check(&window, &access)?;
    let count = icons::unhide_icons(app_handle.clone(), targets)?;
    notify_visibility_change(&app_handle, count);
    Ok(count)
}

fn notify_visibility_change(app: &tauri::AppHandle, count: usize) {
    use tauri::Emitter;
    if count > 0 {
        let _ = app.emit("desktopgo://icon-visibility-changed", ());
    }
}

fn entry_guard(body: &tauri::ipc::InvokeBody) -> Result<Option<String>, String> {
    use serde_json::Value;
    let tauri::ipc::InvokeBody::Json(Value::Object(payload)) = body else {
        return Err("entry-conflict".into());
    };
    if payload.contains_key("ai_managed") || payload.contains_key("expected_version") {
        return Err("entry-conflict".into());
    }
    match (payload.get("aiManaged"), payload.get("expectedVersion")) {
        (None, None) => Ok(None),
        (Some(Value::Bool(true)), Some(Value::String(v)))
            if v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            Ok(Some(v.clone()))
        }
        _ => Err("entry-conflict".into()),
    }
}

#[test]
fn entry_guard_does_not_downgrade_missing_or_invalid_versions() {
    use serde_json::json;
    use tauri::ipc::InvokeBody::Json;
    assert_eq!(entry_guard(&Json(json!({"input":{}}))), Ok(None));
    for payload in [
        json!({"aiManaged":true}),
        json!({"aiManaged":true,"expectedVersion":null}),
        json!({"aiManaged":true,"expectedVersion":"bad"}),
        json!({"expectedVersion":"a".repeat(64)}),
        json!({"ai_managed":true}),
    ] {
        assert!(entry_guard(&Json(payload)).is_err());
    }
    assert!(entry_guard(&Json(
        json!({"aiManaged":true,"expectedVersion":"a".repeat(64)})
    ))
    .unwrap()
    .is_some());
}

#[tauri::command]
pub fn delete_icons(
    window: tauri::Window,
    targets: Vec<IconMutationTarget>,
    preserve_source_files: Option<bool>,
    access: Option<String>,
    request: tauri::ipc::Request<'_>,
) -> Result<usize, String> {
    use tauri::Manager;
    let guard =
        icons::deletion::parse(request.body(), window.label(), entry_guard(request.body())?)?;
    let grant = crate::hidden_icons::EditAccess::new(&window, access.as_deref());
    grant.check()?;
    if let icons::deletion::Guard::Manual(batch, _) = &guard {
        batch.authorize(window.label(), grant.hidden())?;
    }
    icons::delete_icons(
        window.app_handle().clone(),
        targets,
        preserve_source_files.unwrap_or(false),
        &grant,
        guard,
    )
}

#[tauri::command]
pub async fn scan_invalid_icons(
    app_handle: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<icons::InvalidIconEntry>, String> {
    let audit_ids = audit_scope(request.body(), &[])?;
    tauri::async_runtime::spawn_blocking(move || icons::scan_invalid_icons(app_handle, audit_ids))
        .await
        .map_err(|error| format!("Failed to scan invalid icons: {}", error))?
}

#[tauri::command]
pub fn import_dropped_paths(
    app_handle: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<ImportDroppedPathsResult, String> {
    icons::import_dropped_paths(app_handle, paths)
}

#[tauri::command]
pub async fn create_icon_entry(
    app_handle: tauri::AppHandle,
    input: CreateIconEntryInput,
    request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, crate::imported_files::ImportError> {
    let guard = entry_guard(request.body())?;
    if guard.is_some() && input.move_source_file {
        return Err("entry-conflict".into());
    }
    // 移动导入可能需要跨盘复制整个文件夹，不能阻塞启动台的窗口线程。
    tauri::async_runtime::spawn_blocking(move || {
        let mut receipt = None;
        let result = icons::create_icon_entry(app_handle, input, guard, &mut receipt)?;
        let mut response = serde_json::to_value(result).map_err(|e| e.to_string())?;
        if let Some((id, version, library)) = receipt {
            response["managed_library"] = library.into();
            response["managed_id"] = id.into();
            response["managed_version"] = version.into();
        }
        Ok(response)
    })
    .await
    .map_err(|error| format!("导入图标失败：{error}"))?
}

#[tauri::command]
pub fn get_imported_files_directory(app_handle: tauri::AppHandle) -> Result<String, String> {
    let path = crate::imported_files::configured_directory(&app_handle)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn get_default_imported_files_directory() -> Result<String, String> {
    crate::imported_files::default_directory_string()
}

#[tauri::command]
pub fn set_imported_files_directory(
    app_handle: tauri::AppHandle,
    path: String,
) -> Result<String, String> {
    crate::imported_files::set_directory(&app_handle, &path)
}

#[tauri::command]
pub fn review_dropped_file_move(
    app_handle: tauri::AppHandle,
    path: String,
    file_name: Option<String>,
) -> Result<crate::imported_files::MoveReview, String> {
    crate::imported_files::review_source(&app_handle, &path, file_name.as_deref())
}

/// 「快捷导入」：扫描已安装应用并标注重复状态。COM 解析与目录枚举都可能有
/// 秒级开销，放到阻塞线程池避免卡住主线程。
#[tauri::command]
pub async fn scan_installed_apps(
    app_handle: tauri::AppHandle,
) -> Result<Vec<ScannedInstalledApp>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(icons::scan_installed_apps(app_handle)))
        .await
        .map_err(|error| format!("Failed to scan installed apps: {}", error))?
}

/// 「快捷导入」：按用户勾选的结果批量创建图标条目。图标提取是重活，
/// 同样放到阻塞线程池执行。
#[tauri::command]
pub async fn import_app_entries(
    app_handle: tauri::AppHandle,
    entries: Vec<CreateIconEntryInput>,
) -> Result<ImportDroppedPathsResult, String> {
    tauri::async_runtime::spawn_blocking(move || icons::import_app_entries(app_handle, entries))
        .await
        .map_err(|error| format!("Failed to import app entries: {}", error))?
}

#[tauri::command]
pub fn update_icon_entry(
    window: tauri::Window,
    app_handle: tauri::AppHandle,
    input: icons::UpdateIconEntryInput,
    access: Option<String>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let guard = entry_guard(request.body())?;
    if guard.is_some() && access.is_some() {
        return Err("entry-conflict".into());
    }
    let scope = crate::hidden_icons::EditAccess::new(&window, access.as_deref());
    icons::update_icon_entry(app_handle, input, &scope, guard)
}

#[tauri::command]
pub async fn extract_website_icon(url: String) -> Result<WebsiteIconResult, String> {
    icons::extract_website_icon(url).await
}

#[tauri::command]
pub async fn rename_icon_entry(
    window: tauri::Window,
    app_handle: tauri::AppHandle,
    id: String,
    name: String,
    access: Option<String>,
) -> Result<Vec<icons::IconRenameResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = crate::hidden_icons::EditAccess::new(&window, access.as_deref());
        let changes = icons::rename_icon_entry(app_handle, &id, &name, &scope)?;
        scope.check()?;
        Ok(changes)
    })
    .await
    .map_err(|error| format!("无法完成文件重命名：{error}"))?
}

#[tauri::command]
pub async fn get_running_app_states(
    window: tauri::Window,
    apps: Option<Vec<icons::RunningAppEntry>>,
    revision: Option<String>,
    foreground_only: Option<bool>,
) -> Result<Option<icons::RunningAppUpdate>, String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        if window.label() != "main" || !crate::running_app_status::visible(hwnd) {
            return Ok(None);
        }
        let covered = crate::running_app_status::covered(hwnd);
        tauri::async_runtime::spawn_blocking(move || {
            crate::running_app_status::running_states(
                apps,
                revision,
                foreground_only.unwrap_or_default(),
                covered,
            )
        })
        .await
        .map_err(|error| format!("Could not check running apps: {error}"))?
        .map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, apps, revision, foreground_only);
        Ok(None)
    }
}

#[tauri::command]
pub async fn launch_app(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    // 必须离开主线程：唤起已在运行的程序时要等目标窗口自己完成还原（见 running_app.rs），
    // 在启动台的 UI 线程上做这件事会让它的失焦/隐藏逻辑嵌套进跨进程的窗口操作里。
    let started = std::time::Instant::now();
    let handle = app_handle.clone();
    let result = tauri::async_runtime::spawn_blocking(move || icons::launch_app(handle, path))
        .await
        .map_err(|error| format!("Failed to launch app: {error}"))?;
    #[cfg(windows)]
    if result.is_ok() {
        crate::running_app_status::notify(&app_handle, true);
    }
    eprintln!(
        "[timing] launch_app command total={}ms",
        started.elapsed().as_millis()
    );
    result
}

#[tauri::command]
pub async fn show_shell_context_menu(
    window: tauri::WebviewWindow,
    path: String,
    icon_id: Option<String>,
    anchor: Option<tauri::PhysicalPosition<i32>>,
    reveal_label: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use tauri::Manager;

        let handle = window.app_handle().clone();
        let path = path.clone();
        tauri::async_runtime::spawn_blocking(move || {
            icons::validate_icon_path(&handle, &path, icon_id.as_deref())
        })
        .await
        .map_err(|error| format!("Failed to validate the Shell menu entry: {error}"))??;
    }
    #[cfg(not(windows))]
    let _ = icon_id;
    crate::shell_context_menu::show_shell_context_menu(window, path, anchor, reveal_label).await
}

#[tauri::command]
pub async fn get_drag_preview_icon(path: String, icon_size: i32) -> Result<String, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let size = if icon_size <= 0 { 32 } else { icon_size };
    tauri::async_runtime::spawn_blocking(move || icons::get_path_icon_base64(&trimmed, size))
        .await
        .map_err(|error| format!("Failed to extract drag preview icon: {}", error))
}

#[tauri::command]
pub async fn get_custom_icon_source(path: String) -> Result<String, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    tauri::async_runtime::spawn_blocking(move || icons::get_custom_icon_source(&trimmed))
        .await
        .map_err(|error| format!("Failed to load custom icon source: {error}"))?
}

#[tauri::command]
pub async fn optimize_icon_image(data_uri: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || icons::optimize_icon_data_uri(&data_uri))
        .await
        .map_err(|error| format!("Failed to join icon optimization: {error}"))?
}
