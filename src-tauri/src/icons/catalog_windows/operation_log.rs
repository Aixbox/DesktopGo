use std::collections::HashSet;
use std::path::{Component, Path, Prefix};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::source::IconSource;
use super::storage::{lock_icon_library, read_icon_snapshot, write_snapshot_file_atomically};
use crate::icons::models::SnapshotIconItem;

const LIMIT: usize = 500;
const FILE: &str = "operation-log.json";
static LOG_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum SourceResult {
    Kept,
    ManagedRemoved,
    Skipped,
    Recycled,
    RecycleFailed,
    Unconfirmed,
    Missing,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Action {
    Create,
    Import,
    MoveIn,
    MoveOut { saved: bool },
    Rename,
    Hide,
    Unhide,
    Delete { saved: bool, source: SourceResult },
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Entry {
    at: u64,
    #[serde(flatten)]
    action: Action,
    path: Option<String>,
    previous: Option<String>,
    private: bool,
}

// Match earlier records on hide without storing raw legacy IDs. Only Entry crosses IPC.
#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    icon: Option<String>,
    entry: Entry,
}

// Only log local filesystem paths, never display names, resolved targets or launch options.
fn local_path(path: &Path) -> Option<String> {
    let Component::Prefix(prefix) = path.components().next()? else {
        return None;
    };
    if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) || !path.is_absolute() {
        return None;
    }
    let raw = path.to_str()?;
    let value = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    let tail = value.get(2..)?;
    if tail.contains(['"', '?', ':', '|', '<', '>', '=', '@'])
        || tail.replace(" - ", " ").contains(" -")
        || tail.contains(" /")
        || tail.chars().any(char::is_control)
    {
        return None;
    }
    if value.len() > 1024 {
        return Some(path.file_name()?.to_str()?.to_owned());
    }
    Some(value.replace('/', r"\"))
}

fn object_path(item: &SnapshotIconItem) -> &Path {
    let entry = Path::new(&item.path);
    if entry
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|dir| dir == "icon-library-entries")
        && !item.drag_out_source.is_empty()
    {
        Path::new(&item.drag_out_source)
    } else {
        entry
    }
}

fn icon_key(item: &SnapshotIconItem) -> String {
    format!("{:x}", Sha256::digest(item.id.as_bytes()))
}

impl Record {
    fn new(action: Action, path: &Path) -> Self {
        Self {
            icon: None,
            entry: Entry {
                at: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
                action,
                path: local_path(path),
                previous: None,
                private: false,
            },
        }
    }

    pub(super) fn for_icon(item: &SnapshotIconItem, action: Action) -> Self {
        let mut record = Self::new(action, object_path(item));
        if item.hidden || matches!(record.entry.action, Action::Unhide) {
            record.redact();
        } else {
            record.icon = Some(icon_key(item));
        }
        record
    }

    pub(super) fn with_paths(mut self, previous: &Path, path: &Path) -> Self {
        if !self.entry.private {
            self.entry.previous = local_path(previous);
            self.entry.path = local_path(path);
        }
        self
    }

    fn redact(&mut self) {
        self.icon = None;
        self.entry.path = None;
        self.entry.previous = None;
        self.entry.private = true;
    }
}

fn redact_hidden(records: &mut [Record], icons: &[SnapshotIconItem]) {
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for item in icons.iter().filter(|item| item.hidden) {
        ids.insert(icon_key(item));
        for path in [&item.path, &item.drag_out_source, &item.target_path] {
            if let Some(path) = local_path(Path::new(path)) {
                paths.insert(path.to_lowercase());
            }
        }
    }
    if ids.is_empty() {
        return;
    }
    // Include the creation record (which precedes the icon ID) even after a rename.
    for record in records.iter() {
        if record.icon.as_deref().is_some_and(|id| ids.contains(id)) {
            for path in [&record.entry.path, &record.entry.previous]
                .into_iter()
                .flatten()
            {
                paths.insert(path.to_lowercase());
            }
        }
    }
    for record in records {
        if record.icon.as_deref().is_some_and(|id| ids.contains(id))
            || [&record.entry.path, &record.entry.previous]
                .into_iter()
                .flatten()
                .any(|path| {
                    let normalized = path.to_lowercase();
                    Path::new(&normalized)
                        .ancestors()
                        .any(|parent| paths.contains(parent.to_string_lossy().as_ref()))
                })
        {
            record.redact();
        }
    }
}

fn read(path: &Path) -> Result<Vec<Record>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Invalid operation log".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("Cannot read operation log".into()),
    }
}

// Serialize append and clear across all windows. An explicit clear can also reset
// a malformed log, while ordinary appends preserve it on read failure.
fn update(
    path: &Path,
    append: Option<Vec<Record>>,
    icons: &[SnapshotIconItem],
) -> Result<(), String> {
    let _guard = LOG_LOCK.lock().map_err(|error| error.to_string())?;
    let mut records = Vec::new();
    if let Some(batch) = append {
        records = read(path)?;
        records.extend(batch);
        redact_hidden(&mut records, icons);
        records.drain(..records.len().saturating_sub(LIMIT));
    }
    let json = serde_json::to_string(&records).map_err(|error| error.to_string())?;
    write_snapshot_file_atomically(path, &json)
}

pub(super) fn record(app: &AppHandle, batch: Vec<Record>, icons: &[SnapshotIconItem]) {
    let result = crate::storage_profile::app_local_data_path(app, FILE)
        .and_then(|path| update(&path, Some(batch), icons));
    if result.is_err() {
        log::warn!("Could not save operation log");
    }
    let _ = app.emit_to("settings", "desktopgo:operation-log-changed", ());
}

pub(super) fn record_imports(app: &AppHandle, icons: &[SnapshotIconItem], count: usize) {
    let imported = &icons[icons.len().saturating_sub(count)..];
    let batch = imported
        .iter()
        .map(|item| Record::for_icon(item, Action::Import))
        .collect();
    record(app, batch, icons);
}

// File creation and confirmed drag-out run outside the catalog's edit lock.
pub(super) fn record_file(app: &AppHandle, event: Record) {
    let Ok(_library) = lock_icon_library() else {
        return;
    };
    if let Ok(snapshot) = read_icon_snapshot(app, IconSource::Library) {
        let icons = snapshot
            .as_ref()
            .map_or(&[][..], |snapshot| snapshot.icons.as_slice());
        record(app, vec![event], icons);
    }
}

pub(crate) fn created(app: &AppHandle, path: &Path) {
    record_file(app, Record::new(Action::Create, path));
}

#[tauri::command]
pub(crate) async fn list_operation_log(window: WebviewWindow) -> Result<Vec<Entry>, String> {
    if window.label() != "settings" {
        return Err("Settings window required".into());
    }
    tauri::async_runtime::spawn_blocking(move || list(window.app_handle()))
        .await
        .map_err(|_| "Cannot read operation log".to_string())?
}

fn list(app: &AppHandle) -> Result<Vec<Entry>, String> {
    let _library = lock_icon_library()?;
    let mut records = read(&crate::storage_profile::app_local_data_path(app, FILE)?)?;
    // Fail closed if the library is unreadable or redaction previously failed to persist.
    if !records.is_empty() {
        if let Some(snapshot) = read_icon_snapshot(app, IconSource::Library)
            .map_err(|_| "Cannot verify icon visibility")?
        {
            redact_hidden(&mut records, &snapshot.icons);
        }
    }
    Ok(latest(records))
}

fn latest(mut records: Vec<Record>) -> Vec<Entry> {
    records.reverse();
    records.sort_by_key(|row| std::cmp::Reverse(row.entry.at));
    records
        .into_iter()
        .take(LIMIT)
        .map(|row| row.entry)
        .collect()
}

#[tauri::command]
pub(crate) fn clear_operation_log(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Settings window required".into());
    }
    let path = crate::storage_profile::app_local_data_path(window.app_handle(), FILE)?;
    update(&path, None, &[]).map_err(|_| "Cannot clear operation log".into())
}
