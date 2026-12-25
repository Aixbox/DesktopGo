use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;

const DB_FILE_NAME: &str = "app_state.db";
const CREATE_KV_TABLE_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
)
"#;
const CREATE_LAYOUT_PERFORMANCE_TABLE_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS layout_performance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phase TEXT NOT NULL,
  duration_ms REAL NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  metadata TEXT
)
"#;
const CREATE_LAYOUT_PERFORMANCE_INDEX_SQL: &str = r#"
CREATE INDEX IF NOT EXISTS idx_layout_performance_timestamp
  ON layout_performance(timestamp_ms DESC)
"#;
const UPSERT_KV_SQL: &str = r#"
INSERT INTO kv_store (key, value, updated_at)
VALUES (?1, ?2, strftime('%s', 'now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
"#;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutPayloadEntry {
    pub key: String,
    pub payload: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutPayloadValue {
    pub key: String,
    pub payload: Option<String>,
}

fn resolve_db_path(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::storage_profile::app_local_data_path(app_handle, DB_FILE_NAME)
}

pub(crate) fn open_db(app_handle: &tauri::AppHandle) -> Result<Connection, String> {
    let db_path = resolve_db_path(app_handle)?;
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open SQLite database {:?}: {}", db_path, e))?;
    conn.execute(CREATE_KV_TABLE_SQL, [])
        .map_err(|e| format!("Failed to initialize SQLite schema: {}", e))?;
    conn.execute(CREATE_LAYOUT_PERFORMANCE_TABLE_SQL, [])
        .map_err(|e| format!("Failed to initialize layout performance schema: {}", e))?;
    conn.execute(CREATE_LAYOUT_PERFORMANCE_INDEX_SQL, [])
        .map_err(|e| format!("Failed to initialize layout performance index: {}", e))?;
    crate::layout_versions::ensure_schema(&conn)?;
    Ok(conn)
}

pub fn get_layout_payload(
    app_handle: &tauri::AppHandle,
    key: &str,
) -> Result<Option<String>, String> {
    let normalized_key = key.trim();
    if normalized_key.is_empty() {
        return Err("Layout key cannot be empty".to_string());
    }

    let conn = open_db(app_handle)?;
    conn.query_row(
        "SELECT value FROM kv_store WHERE key = ?1 LIMIT 1",
        [normalized_key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read layout payload from SQLite: {}", e))
}

pub fn get_layout_payloads(
    app_handle: &tauri::AppHandle,
    keys: &[String],
) -> Result<Vec<LayoutPayloadValue>, String> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }

    let conn = open_db(app_handle)?;
    let mut stmt = conn
        .prepare("SELECT value FROM kv_store WHERE key = ?1 LIMIT 1")
        .map_err(|e| format!("Failed to prepare batched layout payload query: {}", e))?;
    let mut seen = HashSet::new();
    let mut values = Vec::with_capacity(keys.len());

    for key in keys {
        let normalized_key = key.trim();
        if normalized_key.is_empty() {
            return Err("Layout key cannot be empty".to_string());
        }
        if !seen.insert(normalized_key.to_string()) {
            continue;
        }

        let payload = stmt
            .query_row([normalized_key], |row| row.get(0))
            .optional()
            .map_err(|e| format!("Failed to read batched layout payload from SQLite: {}", e))?;
        values.push(LayoutPayloadValue {
            key: normalized_key.to_string(),
            payload,
        });
    }

    Ok(values)
}

pub fn set_layout_payload(
    app_handle: &tauri::AppHandle,
    key: &str,
    payload: &str,
) -> Result<(), String> {
    let normalized_key = key.trim();
    if normalized_key.is_empty() {
        return Err("Layout key cannot be empty".to_string());
    }

    let conn = open_db(app_handle)?;
    conn.execute(UPSERT_KV_SQL, params![normalized_key, payload])
        .map_err(|e| format!("Failed to write layout payload to SQLite: {}", e))?;

    Ok(())
}

pub(crate) fn write_if_current(
    connection: &mut Connection,
    key: &str,
    payload: &str,
    expected_revision: u64,
) -> Result<(), String> {
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let revision = transaction
        .query_row(
            "SELECT COALESCE(json_extract(value, '$.revision'), 0) FROM kv_store WHERE key = ?1",
            [key],
            |row| row.get::<_, u64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();
    if revision != expected_revision {
        return Err("布局已更改，请重新预览。".into());
    }
    transaction
        .execute(UPSERT_KV_SQL, params![key, payload])
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

#[test]
fn stale_organize_requests_cannot_replace_newer_layouts() {
    let mut connection = Connection::open_in_memory().unwrap();
    connection.execute(CREATE_KV_TABLE_SQL, []).unwrap();
    write_if_current(&mut connection, "paged", r#"{"revision":1}"#, 0).unwrap();
    write_if_current(&mut connection, "paged", r#"{"revision":2}"#, 1).unwrap();
    assert!(write_if_current(&mut connection, "paged", "{}", 1).is_err());
    write_if_current(&mut connection, "paged", r#"{"revision":3}"#, 2).unwrap();
    assert!(write_if_current(&mut connection, "scroll", "{}", 2).is_err());
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct SearchPreferenceChange {
    key: String,
    expected: serde_json::Value,
    value: serde_json::Value,
}

fn valid_search_value(key: &str, value: &serde_json::Value) -> bool {
    match key {
        "liveOnType" | "autoSelectFirst" | "openOnEnter" | "openOnDoubleClick" | "matchPath"
        | "matchCase" | "regex" | "matchWholeWord" | "rememberLastFilter" => value.is_boolean(),
        "debounceMs" => value.as_u64().is_some_and(|n| (50..=500).contains(&n)),
        "maxResultsPerPage" => value.as_u64().is_some_and(|n| (10..=200).contains(&n)),
        "defaultFilter" => matches!(
            value.as_str(),
            Some(
                "all"
                    | "files"
                    | "folders"
                    | "audio"
                    | "compressed"
                    | "documents"
                    | "executables"
                    | "pictures"
                    | "videos"
            )
        ),
        "sortBy" => {
            value.is_string()
                && serde_json::from_value::<crate::everything::SearchSort>(value.clone()).is_ok()
        }
        _ => false,
    }
}

pub(crate) fn commit_search_preferences(
    conn: &mut Connection,
    changes: Vec<SearchPreferenceChange>,
) -> Result<(), String> {
    if changes.is_empty() || changes.len() > 13 {
        return Err("invalid".into());
    }
    let failed = |_| "failed".to_owned();
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(failed)?;
    let mut seen = HashSet::new();
    for change in changes {
        if !valid_search_value(&change.key, &change.value) || !seen.insert(change.key.clone()) {
            return Err("invalid".into());
        }
        let key = format!("search.{}", change.key);
        let raw: Option<String> = tx
            .query_row("SELECT value FROM kv_store WHERE key=?1", [&key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(failed)?;
        let old = raw
            .map(|s| serde_json::from_str::<serde_json::Value>(&s))
            .transpose()
            .map_err(|_| "conflict")?
            .unwrap_or_default();
        if old != change.expected {
            return Err("conflict".into());
        }
        tx.execute(UPSERT_KV_SQL, params![key, change.value.to_string()])
            .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

#[test]
fn search_changes_are_scoped_atomic_and_reject_stale_undo() {
    use serde_json::json;
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(CREATE_KV_TABLE_SQL).unwrap();
    let update = |key: &str, expected, value| SearchPreferenceChange {
        key: key.into(),
        expected,
        value,
    };
    for key in [
        "autoStartRuntime",
        "bestMatchFolders",
        "password",
        "sortBy",
        "maxResultsPerPage",
    ] {
        assert_eq!(
            commit_search_preferences(&mut db, vec![update(key, json!(null), json!(true))]),
            Err("invalid".into())
        );
    }
    let set = || update("matchPath", json!(null), json!(true));
    assert_eq!(
        commit_search_preferences(
            &mut db,
            vec![set(), update("debounceMs", json!(80), json!(90))]
        ),
        Err("conflict".into())
    );
    commit_search_preferences(&mut db, vec![set()]).unwrap();
    assert_eq!(
        commit_search_preferences(&mut db, vec![set()]),
        Err("conflict".into())
    );
    commit_search_preferences(
        &mut db,
        vec![update("matchPath", json!(true), json!(false))],
    )
    .unwrap();
}

pub fn set_layout_payloads(
    app_handle: &tauri::AppHandle,
    entries: &[LayoutPayloadEntry],
) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }

    let mut conn = open_db(app_handle)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to begin batched SQLite transaction: {}", e))?;
    {
        let mut stmt = tx
            .prepare(UPSERT_KV_SQL)
            .map_err(|e| format!("Failed to prepare batched SQLite write: {}", e))?;
        for entry in entries {
            let normalized_key = entry.key.trim();
            if normalized_key.is_empty() {
                return Err("Layout key cannot be empty".to_string());
            }
            stmt.execute(params![normalized_key, entry.payload.as_str()])
                .map_err(|e| format!("Failed to write batched layout payload to SQLite: {}", e))?;
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit batched SQLite transaction: {}", e))?;
    Ok(())
}
