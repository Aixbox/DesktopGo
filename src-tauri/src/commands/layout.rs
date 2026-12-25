use crate::layout_db;
use crate::layout_versions;

#[tauri::command]
pub fn list_layout_versions(
    app_handle: tauri::AppHandle,
    scope: String,
) -> Result<Vec<layout_versions::LayoutVersionMeta>, String> {
    layout_versions::list_layout_versions(&app_handle, &scope)
}

#[tauri::command]
pub fn get_layout_version(
    app_handle: tauri::AppHandle,
    id: String,
) -> Result<Option<layout_versions::LayoutVersionDetail>, String> {
    layout_versions::get_layout_version(&app_handle, &id)
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum VersionInput {
    Legacy(String),
    Checked {
        raw: String,
        source: layout_versions::SaveSource,
    },
}

#[tauri::command]
pub fn save_layout_version(
    app_handle: tauri::AppHandle,
    scope: String,
    kind: String,
    name: Option<String>,
    payload: VersionInput,
) -> Result<layout_versions::LayoutVersionMeta, String> {
    let input = match payload {
        VersionInput::Legacy(raw) => (raw, None),
        VersionInput::Checked { raw, source } => (raw, Some(source)),
    };
    layout_versions::save_layout_version(&app_handle, &scope, &kind, name.as_deref(), input)
}

#[tauri::command]
pub fn rename_layout_version(
    app_handle: tauri::AppHandle,
    id: String,
    name: String,
    expected: Option<layout_versions::ExpectedVersion>,
) -> Result<(), String> {
    layout_versions::mutate_saved(
        &layout_db::open_db(&app_handle)?,
        &id,
        Some(&name),
        expected,
    )
}

#[tauri::command]
pub fn delete_layout_version(
    app_handle: tauri::AppHandle,
    id: String,
    expected: Option<layout_versions::ExpectedVersion>,
) -> Result<(), String> {
    layout_versions::mutate_saved(&layout_db::open_db(&app_handle)?, &id, None, expected)
}

#[tauri::command]
pub fn get_layout_payload(
    app_handle: tauri::AppHandle,
    key: String,
) -> Result<Option<String>, String> {
    layout_db::get_layout_payload(&app_handle, &key)
}

#[tauri::command]
pub fn get_layout_payloads(
    app_handle: tauri::AppHandle,
    keys: Vec<String>,
) -> Result<Vec<layout_db::LayoutPayloadValue>, String> {
    layout_db::get_layout_payloads(&app_handle, &keys)
}

#[tauri::command]
pub fn set_layout_payload(
    app_handle: tauri::AppHandle,
    key: String,
    payload: String,
    expected_revision: Option<u64>,
) -> Result<(), String> {
    if let Some(revision) = expected_revision {
        let mut connection = layout_db::open_db(&app_handle)?;
        return layout_db::write_if_current(&mut connection, &key, &payload, revision);
    }
    layout_db::set_layout_payload(&app_handle, &key, &payload)
}

mod reset_pair;

#[tauri::command]
pub fn set_layout_payloads(
    app_handle: tauri::AppHandle,
    entries: serde_json::Value,
) -> Result<(), String> {
    match reset_pair::decode(entries)? {
        reset_pair::Batch::Legacy(entries) => layout_db::set_layout_payloads(&app_handle, &entries),
        reset_pair::Batch::Reset(request) => {
            let mut connection = layout_db::open_db(&app_handle)?;
            reset_pair::commit(&mut connection, &request)
        }
    }
}
