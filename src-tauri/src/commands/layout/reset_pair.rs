//! Controlled settings reset. Legacy array writes retain their original semantics.
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::Value;

const PAGED: &str = "desktopgo.launchpad.layout.v1";
const SCROLL: &str = "desktopgo.launchpad.layout.scroll.v1";
const INVALID: &str = "布局数据无效，请重新加载。";
const CONFLICT: &str = "布局已更改，请重新预览。";
const EMPTY: &str = r#"{"version":10,"items":[],"slots":[],"dockKeys":[],"placements":[]}"#;

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Batch {
    Legacy(Vec<crate::layout_db::LayoutPayloadEntry>),
    Reset(Box<Reset>),
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Reset {
    ResetLayouts { paged: Entry, scroll: Entry },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    expected: Expected,
    payload: String,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "camelCase", deny_unknown_fields)]
enum Expected {
    Missing {},
    Present { raw: String, integrity: String },
}

pub(super) fn decode(entries: Value) -> Result<Batch, String> {
    serde_json::from_value(entries).map_err(|_| INVALID.to_owned())
}

// Match layoutCommit.ts (JS code units, not UTF-8 bytes). Re-serializing a
// serde_json::Value would reorder nested keys and change the checksum.
fn checksum(text: &str) -> String {
    let hash = text.encode_utf16().fold(2166136261_u32, |hash, unit| {
        (hash ^ u32::from(unit)).wrapping_mul(16777619)
    });
    format!("{hash:08x}")
}

fn revision(raw: &str, integrity: &str) -> Result<u64, String> {
    let mut value: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let layout = value.as_object_mut().ok_or(INVALID)?;
    let revision = layout
        .remove("revision")
        .and_then(|n| n.as_u64())
        .filter(|n| *n < 9_007_199_254_740_991)
        .ok_or(INVALID)?;
    let digest = layout.remove("checksum").ok_or(INVALID)?;
    if digest != checksum(integrity)
        || value["version"] != 10
        || !value["items"].is_array()
        || !value["slots"].is_array()
        || !value["dockKeys"].is_array()
        || value != serde_json::from_str::<Value>(integrity).map_err(|_| INVALID)?
    {
        return Err(INVALID.into());
    }
    Ok(revision)
}

fn reset_payload(next: u64) -> String {
    format!(
        r#"{},"revision":{next},"checksum":"{}"}}"#,
        &EMPTY[..EMPTY.len() - 1],
        checksum(EMPTY)
    )
}

impl Entry {
    fn baseline(&self) -> Result<Option<&str>, String> {
        let (raw, previous) = match &self.expected {
            Expected::Missing {} => (None, 0),
            Expected::Present { raw, integrity } => (Some(raw.as_str()), revision(raw, integrity)?),
        };
        // No caller-selected key, replacement layout or revision is accepted.
        if self.payload != reset_payload(previous + 1) {
            return Err(INVALID.into());
        }
        Ok(raw)
    }
}

fn read(tx: &Transaction<'_>, key: &str) -> Result<Option<String>, String> {
    tx.query_row("SELECT value FROM kv_store WHERE key=?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(|error| error.to_string())
}

pub(super) fn commit(conn: &mut Connection, request: &Reset) -> Result<(), String> {
    let Reset::ResetLayouts { paged, scroll } = request;
    let entries = [(PAGED, paged), (SCROLL, scroll)];
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    // Acquire SQLite's write reservation before either read. None is not the
    // same as an existing empty layout, even when its revision is zero.
    for (key, entry) in entries {
        if read(&tx, key)?.as_deref() != entry.baseline()? {
            return Err(CONFLICT.into());
        }
    }
    for (key, entry) in entries {
        let count = tx
            .execute(
                "INSERT INTO kv_store(key,value,updated_at) VALUES(?1,?2,strftime('%s','now'))
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                params![key, entry.payload],
            )
            .map_err(|error| error.to_string())?;
        if count != 1 {
            return Err(CONFLICT.into());
        }
    }
    for (key, entry) in entries {
        if read(&tx, key)?.as_deref() != Some(entry.payload.as_str()) {
            return Err(CONFLICT.into());
        }
    }
    tx.commit().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
