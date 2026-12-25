use crate::everything::{self, SearchPage, SearchQuery, SearchRuntimeStatus};
use crate::icons;
use crate::launcher_catalog::{
    self, DefaultLauncherFolder, LauncherCatalogConfig, LauncherCatalogSnapshot,
};
use crate::search_preview::{self, SearchPreview};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultIcon {
    path: String,
    icon_base64: String,
}

/// One visible row. `is_folder` is carried from the search result so the icon
/// pipeline never has to stat the path again.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIconRequest {
    path: String,
    #[serde(default)]
    is_folder: bool,
}

#[tauri::command]
pub async fn start_search_runtime(
    app_handle: tauri::AppHandle,
) -> Result<SearchRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || everything::start_search_runtime(&app_handle))
        .await
        .map_err(|error| format!("Failed to join start_search_runtime task: {}", error))?
}

#[tauri::command]
pub fn get_search_runtime_status() -> Result<SearchRuntimeStatus, String> {
    everything::get_search_runtime_status()
}

#[tauri::command]
pub async fn search_files(
    app_handle: tauri::AppHandle,
    query: SearchQuery,
) -> Result<SearchPage, String> {
    tauri::async_runtime::spawn_blocking(move || everything::search_files(&app_handle, query))
        .await
        .map_err(|error| format!("Failed to join search_files task: {}", error))?
}

#[derive(Serialize)]
pub struct LocalPage {
    page: SearchPage,
    identities: Vec<String>,
    version: String,
    challenge: Option<String>,
}

// Reject devices, remote paths, ADS, spoofed names, and shell/URL syntax before
// touching the filesystem. Only the trusted in-app result view receives paths.
fn local_name(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 3
        && bytes[0].is_ascii_alphabetic()
        && &bytes[1..3] == b":\\"
        && !path.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{fffd}')
        })
        && path[3..].split('\\').all(|part| {
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_uppercase();
            !part.is_empty()
                && !part.ends_with([' ', '.'])
                && !part.contains([':', '/', '"', '*', '?', '<', '>', '|'])
                && !matches!(
                    stem.as_str(),
                    "NUL" | "AUX" | "CON" | "PRN" | "CONIN$" | "CONOUT$"
                )
                && !(stem.chars().count() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT")))
        })
}

#[cfg(windows)]
fn local_identity(hit: &everything::SearchHit) -> Option<String> {
    use std::{
        fs::OpenOptions,
        os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        path::Path,
    };
    use windows::{
        core::PCWSTR,
        Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{
                GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
                FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            },
        },
    };
    if !local_name(&hit.path) || hit.is_file == hit.is_folder {
        return None;
    }
    let root: Vec<_> = hit.path[..3].encode_utf16().chain([0]).collect();
    const DRIVE_FIXED: u32 = 3;
    if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
        return None;
    }
    let path = Path::new(&hit.path);
    // Inspect top down; never follow a junction to a network share or hidden tree.
    const BLOCKED: u32 = 0x2 | 0x4 | 0x400 | 0x1000; // hidden/system/reparse/offline
    for component in path
        .ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .skip(1)
    {
        if component.symlink_metadata().ok()?.file_attributes() & BLOCKED != 0 {
            return None;
        }
    }
    let file = OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.ok()?;
    if info.dwFileAttributes & BLOCKED != 0
        || (info.dwFileAttributes & 0x10 != 0) != hit.is_folder
        || (hit.is_file && info.nNumberOfLinks != 1)
    {
        return None;
    }
    Some(format!(
        "{}:{}:{}:{}:{}:{}:{}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.ftCreationTime.dwHighDateTime,
        info.ftCreationTime.dwLowDateTime,
        info.ftLastWriteTime.dwHighDateTime,
        info.ftLastWriteTime.dwLowDateTime
    ))
}

#[cfg(not(windows))]
fn local_identity(_: &everything::SearchHit) -> Option<String> {
    None
}

#[cfg(windows)]
use crate::icons::with_search_visibility;
use tauri::Manager;
#[cfg(not(windows))]
fn with_search_visibility<T>(
    _: &tauri::AppHandle,
    _: impl FnOnce(&dyn Fn(&str) -> bool) -> Result<T, String>,
) -> Result<T, String> {
    Err("unavailable".into())
}

fn read_local(app: &tauri::AppHandle, mut query: SearchQuery) -> Result<LocalPage, String> {
    use sha2::{Digest, Sha256};
    let (offset, limit) = (query.offset, query.limit);
    if !(1..=200).contains(&limit) || offset > 100_000 {
        return Err("unavailable".into());
    }
    // Offset and lookahead count only visible hits. Do not echo raw totals,
    // timings or an index into the unfiltered results. Bound the scan.
    query.offset = 0;
    query.limit = 200;
    let mut visible_count = 0;
    let mut identities = Vec::new();
    let mut items = Vec::new();
    let mut page = loop {
        let mut batch = everything::search_local_page(query.clone()).map_err(|_| "unavailable")?;
        let count = batch.items.len() as u32;
        with_search_visibility(app, |allowed| {
            for hit in batch.items.drain(..) {
                if !allowed(&hit.path) {
                    continue;
                }
                if let Some(id) = local_identity(&hit) {
                    visible_count += 1;
                    if visible_count > offset + limit {
                        break;
                    }
                    if visible_count > offset {
                        items.push(hit);
                        identities.push(id);
                    }
                }
            }
            Ok(())
        })?;
        if visible_count > offset + limit || !batch.has_more {
            break batch;
        }
        if count == 0 || query.offset + count > 100_000 {
            return Err("unavailable".into());
        }
        query.offset += count;
    };
    page.items = items;
    page.offset = offset;
    page.limit = limit;
    page.has_more = visible_count > offset + limit;
    page.total_results = visible_count;
    page.took_ms = 0;
    with_search_visibility(app, |allowed| {
        if page.items.iter().all(|h| allowed(&h.path)) {
            Ok(())
        } else {
            Err("conflict".into())
        }
    })?;
    let mut hash = Sha256::new();
    hash.update(page.total_results.to_le_bytes());
    for (hit, id) in page.items.iter().zip(&identities) {
        hash.update(hit.path.as_bytes());
        hash.update([0, hit.is_folder as u8]);
        hash.update(id);
        hash.update(hit.run_count.to_le_bytes());
    }
    Ok(LocalPage {
        page,
        identities,
        version: format!("{:x}", hash.finalize()),
        challenge: None,
    })
}

fn trusted(window: &tauri::WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "denied")?;
    let origin = url.origin().ascii_serialization();
    if !matches!(window.label(), "main" | "ai")
        || !(matches!(
            origin.as_str(),
            "http://tauri.localhost" | "https://tauri.localhost"
        ) || (cfg!(debug_assertions) && origin == "http://localhost:1420"))
    {
        return Err("denied".into());
    }
    Ok(())
}

fn visible(window: &tauri::WebviewWindow) -> Result<(), String> {
    trusted(window)?;
    if !window.is_visible().unwrap_or(false) || !window.is_focused().unwrap_or(false) {
        return Err("denied".into());
    }
    Ok(())
}

fn launchable(hit: &everything::SearchHit) -> bool {
    if !local_name(&hit.path) || hit.is_folder == hit.is_file {
        return false;
    }
    hit.is_folder
        || matches!(
            hit.path
                .rsplit('.')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "exe"
                | "txt"
                | "pdf"
                | "png"
                | "jpg"
                | "jpeg"
                | "bmp"
                | "webp"
                | "mp3"
                | "mp4"
                | "docx"
                | "xlsx"
                | "pptx"
        )
}

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

// One challenge per trusted window. Never store queries, paths or result rows.
struct Ticket {
    nonce: String,
    version: String,
    approved_index: Option<usize>,
    expires: Instant,
}
static TICKETS: LazyLock<Mutex<HashMap<String, Ticket>>> = LazyLock::new(Default::default);

fn window_id(window: &tauri::WebviewWindow) -> Result<String, String> {
    #[cfg(windows)]
    {
        Ok(format!(
            "{}:{:?}",
            window.label(),
            window.hwnd().map_err(|_| "denied")?
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("unavailable".into())
    }
}

fn issue(
    window: &tauri::WebviewWindow,
    version: String,
    approved_index: Option<usize>,
) -> Result<String, String> {
    let nonce = uuid::Uuid::new_v4().to_string();
    let owner = window_id(window)?;
    let mut tickets = TICKETS.lock().map_err(|_| "failed")?;
    tickets.retain(|_, t| Instant::now() < t.expires);
    tickets.insert(
        owner,
        Ticket {
            nonce: nonce.clone(),
            version,
            approved_index,
            expires: Instant::now() + Duration::from_secs(10),
        },
    );
    Ok(nonce)
}

fn consume(
    tickets: &mut HashMap<String, Ticket>,
    owner: &str,
    nonce: &str,
    index: usize,
) -> Result<Ticket, String> {
    if tickets.get(owner).is_none_or(|t| t.nonce != nonce) {
        return Err("denied".into());
    }
    let ticket = tickets.remove(owner).ok_or("denied")?;
    if Instant::now() >= ticket.expires {
        return Err("expired".into());
    }
    if ticket.approved_index.is_some_and(|i| i != index) {
        return Err("conflict".into());
    }
    Ok(ticket)
}

#[tauri::command]
pub async fn search_local_page(
    window: tauri::WebviewWindow,
    query: SearchQuery,
    for_approval: Option<bool>,
) -> Result<LocalPage, String> {
    trusted(&window)?;
    let app = window.app_handle().clone();
    let mut result = tauri::async_runtime::spawn_blocking(move || read_local(&app, query))
        .await
        .map_err(|_| "failed")??;
    if for_approval == Some(true) {
        visible(&window)?;
        if result.page.items.is_empty() {
            return Err("denied".into());
        }
        result.challenge = Some(issue(&window, result.version.clone(), None)?);
    }
    Ok(result)
}

// Phase one consumes the challenge and asks the person. Phase two only runs
// after the host has checked the live grant again, and consumes the native vote.
#[tauri::command]
pub async fn open_local_result(
    window: tauri::WebviewWindow,
    query: SearchQuery,
    index: usize,
    nonce: String,
    cancel: Option<bool>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    trusted(&window)?;
    let owner = window_id(&window)?;
    {
        let mut tickets = TICKETS.lock().map_err(|_| "failed")?;
        if tickets.get(&owner).is_none_or(|t| t.nonce != nonce) {
            return Err("denied".into());
        }
        if cancel == Some(true) {
            tickets.remove(&owner);
            return Ok(None);
        }
    }
    visible(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Allow the host to revoke while IPC is outstanding. Atomically consume
        // only once, even if the query failed or two submissions raced.
        let current = read_local(window.app_handle(), query);
        let ticket = consume(&mut *TICKETS.lock().map_err(|_| "failed")?, &owner, &nonce, index)?;
        let current = current?;
        let hit = current.page.items.get(index).ok_or("conflict")?;
        if current.version != ticket.version || !launchable(hit) {
            return Err("conflict".into());
        }
        visible(&window)?;
        if ticket.approved_index.is_some() {
            return with_search_visibility(window.app_handle(), |allowed| {
                if !allowed(&hit.path) || local_identity(hit).as_ref() != current.identities.get(index) {
                    return Err("conflict".into());
                }
                tauri_plugin_opener::open_path(&hit.path, None::<&str>).map_err(|_| "failed")?;
                Ok(None)
            });
        }
        let started = Instant::now();
        let target = if hit.is_folder { "文件夹 / Folder" } else { "文件或应用 / File or app" };
        let text = format!(
            "{target}\n{}\n\n仅打开这一次？可能运行程序，无法撤销。\nOpen once? This can run a program and cannot be undone.",
            hit.path
        );
        let approved = window.dialog().message(text)
            .parent(&window).title("DesktopGo · L3").buttons(MessageDialogButtons::YesNo).blocking_show();
        if !approved { return Err("denied".into()); }
        if started.elapsed() >= Duration::from_secs(90) { return Err("expired".into()); }
        trusted(&window)?;
        if window_id(&window)? != owner { return Err("expired".into()); }
        with_search_visibility(window.app_handle(), |allowed| {
            if !allowed(&hit.path) || local_identity(hit).as_ref() != current.identities.get(index) {
                return Err("conflict".into());
            }
            issue(&window, ticket.version, Some(index)).map(Some)
        })
    }).await.map_err(|_| "failed")?
}

#[tauri::command]
pub async fn commit_search_preferences(
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
    changes: Vec<crate::layout_db::SearchPreferenceChange>,
) -> Result<(), String> {
    trusted(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = crate::layout_db::open_db(&app_handle).map_err(|_| "failed")?;
        crate::layout_db::commit_search_preferences(&mut conn, changes)
    })
    .await
    .map_err(|_| "failed")?
}

#[test]
fn search_local_result_vote_is_single_use_window_target_and_time_bound() {
    let mut tickets = HashMap::new();
    let vote = || Ticket {
        nonce: "test".into(),
        version: "v1".into(),
        approved_index: Some(3),
        expires: Instant::now() + Duration::from_secs(1),
    };
    tickets.insert("ai".into(), vote());
    assert!(consume(&mut tickets, "main", "test", 3).is_err());
    assert!(consume(&mut tickets, "ai", "test", 2).is_err());
    assert!(consume(&mut tickets, "ai", "test", 3).is_err());
    tickets.insert(
        "ai".into(),
        Ticket {
            expires: Instant::now(),
            ..vote()
        },
    );
    assert!(consume(&mut tickets, "ai", "test", 3).is_err());
    tickets.insert("ai".into(), vote());
    assert!(consume(&mut tickets, "ai", "test", 3).is_ok());
    assert!(consume(&mut tickets, "ai", "test", 3).is_err());
}

#[test]
fn search_local_page_rejects_non_local_and_ambiguous_names() {
    assert!(local_name(r"C:\Apps\工具.exe"));
    for path in [
        r"\\host\share",
        r"C:\x\..\tool",
        r"C:\nul.txt",
        r"C:\app.exe:stream",
        "C:\\app\u{202e}exe",
        "https://host",
    ] {
        assert!(!local_name(path));
    }
}

#[tauri::command]
pub async fn get_complete_search_snapshot(
    app_handle: tauri::AppHandle,
    query: SearchQuery,
) -> Result<Vec<crate::everything::SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        everything::get_complete_search_snapshot(&app_handle, query)
    })
    .await
    .map_err(|error| format!("Failed to join complete search snapshot task: {error}"))?
}

/// 「最佳匹配」目录清单的完整条目表。扫哪些目录、收哪些类型全部由 `config` 决定，
/// 每次调用都重新枚举，目录内容与配置变化立即反映。
#[tauri::command]
pub async fn get_launcher_catalog(
    app_handle: tauri::AppHandle,
    config: Option<LauncherCatalogConfig>,
) -> Result<LauncherCatalogSnapshot, String> {
    let config = config.unwrap_or_default();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        launcher_catalog::collect_launcher_catalog(config)
    })
    .await
    .map_err(|error| format!("Failed to join launcher catalog task: {error}"))?;
    // 走搜索调试日志，这样「最佳匹配为什么没出现某一项」可以不开 DevTools 就定位。
    // 目标解析数一并记下：合并「程序 + 它的快捷方式」全靠它，为 0 就说明去重失效了。
    let resolved = snapshot
        .entries
        .iter()
        .filter(|entry| entry.has_shortcut_target())
        .count();
    let registered = snapshot
        .entries
        .iter()
        .filter(|entry| entry.registered_app)
        .count();
    let roots = snapshot
        .roots
        .iter()
        .map(|root| format!("{}={}", root.key, root.entry_count))
        .collect::<Vec<_>>()
        .join(" ");
    everything::log_search_debug(
        &app_handle,
        format!(
            "launcher catalog: collected {} entries ({registered} registered apps), {resolved} shortcut targets resolved, roots: {roots}",
            snapshot.entries.len()
        ),
    );
    Ok(snapshot)
}

/// 预设目录（开始菜单、桌面、快速启动的真实路径）。前端首次写入目录清单、
/// 以及用户点「恢复预设目录」时调用；写进清单后它们就是普通目录了。
#[tauri::command]
pub async fn get_default_launcher_folders() -> Result<Vec<DefaultLauncherFolder>, String> {
    tauri::async_runtime::spawn_blocking(launcher_catalog::default_launcher_folders)
        .await
        .map_err(|error| format!("Failed to join default launcher folders task: {error}"))
}

#[tauri::command]
pub async fn get_search_result_icons(
    requests: Vec<SearchIconRequest>,
    icon_size: i32,
) -> Result<Vec<SearchResultIcon>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let requests: Vec<(String, bool)> = requests
            .into_iter()
            .map(|request| (request.path, request.is_folder))
            .collect();
        icons::get_search_result_icons(&requests, icon_size)
            .into_iter()
            .map(|(path, icon_base64)| SearchResultIcon { path, icon_base64 })
            .collect()
    })
    .await
    .map_err(|error| format!("Failed to join search icon task: {error}"))
}

#[tauri::command]
pub async fn get_search_preview(path: String) -> Result<SearchPreview, String> {
    tauri::async_runtime::spawn_blocking(move || search_preview::get_search_preview(&path))
        .await
        .map_err(|error| format!("Failed to join get_search_preview task: {}", error))?
}

#[tauri::command]
pub async fn record_search_result_run(
    app_handle: tauri::AppHandle,
    path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        everything::record_search_result_run(&app_handle, &path)
    })
    .await
    .map_err(|error| format!("Failed to join record_search_result_run task: {}", error))?
}
