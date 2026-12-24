mod archive;
mod database;
mod inventory;
mod legacy;
mod model;
mod references;
mod restore;
#[cfg(test)]
mod tests;

use crate::storage_profile::{self, Profile};
use age::secrecy::SecretString;
use model::*;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_store::StoreExt;
use tempfile::TempDir;
use uuid::Uuid;

struct Preview {
    stage: TempDir,
    manifest: Manifest,
    legacy: bool,
    id: Uuid,
    pass: SecretString,
}
#[derive(Serialize)]
pub(crate) struct Review {
    id: Uuid,
    summary: Summary,
}
#[derive(Default)]
struct State {
    preview: Arc<tokio::sync::Mutex<Option<Preview>>>,
    notice: Mutex<Option<restore::Notice>>,
}
fn roots(app: &AppHandle) -> Result<Roots> {
    let profile = app.state::<Profile>();
    Ok(Roots {
        profile: app.config().identifier.clone(),
        version: app.package_info().version.to_string(),
        local: storage_profile::scoped_dir(&profile.local_root),
        roaming: storage_profile::scoped_dir(&profile.data_root),
        imports: crate::imported_files::default_directory().map_err(|_| Error::Io)?,
    })
}
pub(crate) fn initialize(app: &AppHandle) -> Result<()> {
    let root = roots(app)?;
    let notice = restore::startup(&root).inspect_err(|_| {
        // No WebView can be allowed to open a partially rolled back profile.
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        app.dialog().message("无法完成数据恢复，请关闭占用文件的程序并重新启动 DesktopGo。安全副本在本档案的 Local/Backups 下。\nRestore recovery could not finish. Close programs using these files and restart DesktopGo. The safety copy is in this profile’s Local/Backups folder.")
            .title("DesktopGo").kind(MessageDialogKind::Error).blocking_show();
    })?;
    restore::clean_abandoned(&root);
    app.manage(State {
        notice: Mutex::new(notice),
        ..State::default()
    });
    Ok(())
}
pub(crate) fn show_result(app: &AppHandle) {
    if app
        .state::<State>()
        .notice
        .lock()
        .is_ok_and(|n| n.is_some())
    {
        let _ = crate::window::create_settings_window(app, false, Some("backup"));
    }
}

pub(crate) fn release_preview(app: &AppHandle) {
    if let Some(state) = app.try_state::<State>() {
        let preview = state.preview.clone();
        tauri::async_runtime::spawn_blocking(move || {
            preview.blocking_lock().take();
        });
    }
}
fn authorize(window: &WebviewWindow) -> Result<()> {
    (window.label() == "settings")
        .then_some(())
        .ok_or(Error::UnsafePath)
}
async fn flush(app: &AppHandle) -> Result<()> {
    #[cfg(windows)]
    if app.state::<crate::ai::AiRunRegistry>().busy() {
        return Err(Error::Busy);
    }
    if app.get_webview_window("main").is_some() {
        crate::layout_bridge::dispatch(app, "flushBackup", serde_json::json!({}))
            .await
            .map_err(|_| Error::Flush)?;
    }
    let app = app.clone();
    background(move || flush_stores(&app)).await
}
fn flush_stores(app: &AppHandle) -> Result<()> {
    let root = roots(app)?;
    safe(&root.local)?;
    fs::create_dir_all(&root.local)?;
    // A freshly installed profile may not have opened either store yet.
    if !root.profile_path(DB)?.try_exists()? {
        crate::layout_db::open_db(app).map_err(|_| Error::Database)?;
    }
    if !root.profile_path(SETTINGS)?.try_exists()? {
        storage_profile::settings_store(app).map_err(|_| Error::Flush)?;
    }
    for name in STORES {
        let path = root.roaming.join(name);
        safe(&path)?;
        if let Some(store) = app.get_store(&path) {
            // LazyStore's regular save truncates in place. Do not risk losing
            // existing settings if this disk is already full or JSON is broken.
            let current: serde_json::Map<String, serde_json::Value> =
                store.entries().into_iter().collect();
            if path.try_exists()?
                && json::<serde_json::Map<String, serde_json::Value>>(&path)? == current
            {
                continue;
            }
            fs::create_dir_all(&root.roaming)?;
            let mut temp = tempfile::NamedTempFile::new_in(&root.roaming)?;
            serde_json::to_writer(&mut temp, &current).map_err(|_| Error::Flush)?;
            temp.as_file().sync_all()?;
            if store
                .entries()
                .into_iter()
                .collect::<serde_json::Map<_, _>>()
                != current
            {
                return Err(Error::Changed);
            }
            temp.persist(path).map_err(|_| Error::Flush)?;
        }
    }
    Ok(())
}

fn prepare(root: &Roots, path: &Path, pass: SecretString) -> Result<(Preview, Review)> {
    safe(path)?;
    safe(&root.local)?;
    let legacy = match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_lowercase()
        .as_str()
    {
        "zip" => true,
        "dgobak" => false,
        _ => return Err(Error::Invalid),
    };
    let file = fs::File::open(path)?;
    let stage = restore::temporary(root)?;
    let manifest = if legacy {
        legacy::read(file, &root.profile, stage.path())?
    } else {
        archive::read(file, &root.profile, &pass, Some(stage.path()))?
    };
    let summary = references::inspect(stage.path(), &manifest, legacy)?;
    let id = Uuid::new_v4();
    Ok((
        Preview {
            stage,
            manifest,
            legacy,
            id,
            pass,
        },
        Review { id, summary },
    ))
}
fn confirm(root: &Roots, preview: Preview) -> Result<()> {
    let safety = restore::safety_path(root, preview.id);
    safe(&safety)?;
    fs::create_dir_all(root.local.join("Backups"))?;
    archive::create(root, &safety, &preview.pass)?;
    restore::schedule(
        root,
        preview.stage,
        preview.manifest,
        preview.legacy,
        preview.id,
    )
}

fn lock(window: &WebviewWindow) -> Result<tokio::sync::OwnedMutexGuard<Option<Preview>>> {
    authorize(window)?;
    window
        .state::<State>()
        .preview
        .clone()
        .try_lock_owned()
        .map_err(|_| Error::Busy)
}
async fn background<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|_| Error::Io)?
}
async fn choose(window: &WebviewWindow, save: bool) -> Result<Option<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;
    let window = window.clone();
    background(move || {
        let dialog = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("DesktopGo", &["dgobak"]);
        let selected = if save {
            let time = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let name = format!("DesktopGo-{}-{time}.dgobak", window.package_info().version);
            dialog.set_file_name(name).blocking_save_file()
        } else {
            dialog
                .add_filter("DesktopGo 1.0.9", &["zip"])
                .blocking_pick_file()
        };
        selected
            .map(|p| p.into_path().map_err(|_| Error::UnsafePath))
            .transpose()
    })
    .await
}
#[tauri::command]
pub(crate) async fn backup_create(
    window: WebviewWindow,
    password: String,
) -> Result<Option<Summary>> {
    let guard = lock(&window)?;
    let pass = archive::password(password)?;
    let Some(path) = choose(&window, true).await? else {
        return Ok(None);
    };
    let root = roots(window.app_handle())?;
    flush(window.app_handle()).await?;
    background(move || {
        let _guard = guard;
        archive::create(&root, &path, &pass).map(Some)
    })
    .await
}
#[tauri::command]
pub(crate) async fn backup_preview(
    window: WebviewWindow,
    password: String,
) -> Result<Option<Review>> {
    let mut guard = lock(&window)?;
    let pass = archive::password(password)?;
    let Some(path) = choose(&window, false).await? else {
        return Ok(None);
    };
    let root = roots(window.app_handle())?;
    background(move || {
        let (preview, review) = prepare(&root, &path, pass)?;
        *guard = Some(preview);
        Ok(Some(review))
    })
    .await
}
#[tauri::command]
pub(crate) async fn backup_restore(window: WebviewWindow, id: Uuid) -> Result<()> {
    let mut guard = lock(&window)?;
    if guard.as_ref().map(|p| p.id) != Some(id) {
        return Err(Error::Changed);
    }
    let preview = guard.take().ok_or(Error::Changed)?;
    let root = roots(window.app_handle())?;
    flush(window.app_handle()).await?;
    background(move || confirm(&root, preview)).await?;
    window.app_handle().request_restart();
    Ok(())
}
#[tauri::command]
pub(crate) async fn backup_cancel(window: WebviewWindow, id: Uuid) -> Result<()> {
    let mut guard = lock(&window)?;
    if guard.as_ref().map(|p| p.id) == Some(id) {
        background(move || {
            guard.take();
            Ok(())
        })
        .await?;
    }
    Ok(())
}
#[tauri::command]
pub(crate) fn backup_notice(window: WebviewWindow) -> Result<Option<restore::Notice>> {
    authorize(&window)?;
    let notice = window
        .state::<State>()
        .notice
        .lock()
        .map_err(|_| Error::Busy)?
        .clone();
    Ok(notice)
}
