use crate::icons::deletion::CONFLICT;
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};

const KEYS: [&str; 2] = [
    "desktopgo.launchpad.layout.v1",
    "desktopgo.launchpad.layout.scroll.v1",
];

// Backups also acquire the library lock before opening SQLite. Never wait for
// a writer or create an absent database. The transaction is a write barrier,
// not an attempt to make filesystem changes part of a SQLite transaction.
pub(super) fn run<T>(
    base: &Path,
    id: &str,
    hashes: &[String; 2],
    write: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let mut db =
        Connection::open_with_flags(base.join("app_state.db"), OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| CONFLICT)?;
    guarded(&mut db, id, hashes, write)
}

fn guarded<T>(
    db: &mut Connection,
    id: &str,
    hashes: &[String; 2],
    write: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    db.busy_timeout(Duration::ZERO).map_err(|_| CONFLICT)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| CONFLICT)?;
    for (key, expected) in KEYS.into_iter().zip(hashes) {
        let raw: String = tx
            .query_row("SELECT value FROM kv_store WHERE key=?1", [key], |row| {
                row.get(0)
            })
            .map_err(|_| CONFLICT)?;
        // Bind the exact bytes checked by parsePersistedLayoutStrict (including
        // integrity and geometry), not just a revision that can be reused.
        if &format!("{:x}", Sha256::digest(raw.as_bytes())) != expected {
            return Err(CONFLICT.into());
        }
        let layout: Value = serde_json::from_str(&raw).map_err(|_| CONFLICT)?;
        if !layout["items"].is_array()
            || !layout["dockKeys"].is_array()
            || !layout["version"].is_u64()
            || contains_id(&layout, id)
        {
            return Err(CONFLICT.into());
        }
    }
    let result = write()?;
    tx.commit().map_err(|_| CONFLICT)?;
    Ok(result)
}

// Conservatively include unknown/nested placement formats too. Compare decoded
// JSON values, so escaped IDs match but substrings never do.
fn contains_id(value: &Value, id: &str) -> bool {
    match value {
        Value::String(s) => s == id,
        Value::Array(items) => items.iter().any(|v| contains_id(v, id)),
        Value::Object(fields) => fields.iter().any(|(k, v)| k == id || contains_id(v, id)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn put(db: &Connection, key: &str, raw: &str) -> String {
        db.execute(
            "INSERT OR REPLACE INTO kv_store VALUES (?1, ?2)",
            [key, raw],
        )
        .unwrap();
        format!("{:x}", Sha256::digest(raw.as_bytes()))
    }

    #[test]
    fn rollback_guard_excludes_other_writers_and_refuses_busy_missing_or_corrupt_layouts() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("app_state.db");
        let db = Connection::open(&path).unwrap();
        db.busy_timeout(Duration::ZERO).unwrap();
        db.execute_batch("CREATE TABLE kv_store(key TEXT PRIMARY KEY,value TEXT)")
            .unwrap();
        let raw = r#"{"version":10,"items":[],"dockKeys":["new-10"]}"#;
        let hash = put(&db, KEYS[0], raw);
        let mut hashes = [hash.clone(), hash];
        let reject = || -> Result<(), String> { panic!("unexpected deletion") };
        assert!(run(temp.path(), "new-1", &hashes, reject).is_err());
        hashes[1] = put(&db, KEYS[1], "not-json");
        assert!(run(temp.path(), "new-1", &hashes, reject).is_err());
        hashes[1] = put(&db, KEYS[1], raw);
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert!(run(temp.path(), "new-1", &hashes, reject).is_err());
        db.execute_batch("ROLLBACK").unwrap();
        run(temp.path(), "new-1", &hashes, || {
            assert!(db.execute("UPDATE kv_store SET value='new-1'", []).is_err());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            db.execute("UPDATE kv_store SET value='new-1'", []).unwrap(),
            2
        );
    }

    #[test]
    fn rollback_guard_rejects_fresh_references_even_with_matching_hashes() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE kv_store(key TEXT PRIMARY KEY,value TEXT)")
            .unwrap();
        let empty = json!({"version":10,"items":[],"dockKeys":[]});
        for slot in 0..2 {
            for (field, value) in [
                ("items", json!([{"type":"icon","key":"new"}])),
                ("items", json!([{"type":"folder","children":["new"]}])),
                ("scrollGroups", json!([{"itemIds":["new"]}])),
                ("dockKeys", json!(["new"])),
                ("slots", json!(["new"])),
                ("hotseatEntries", json!([{"kind":"item","id":"new"}])),
                ("coordinates", json!([{"id":"new"}])),
                ("placements", json!([{"id":"new"}])),
            ] {
                let mut hashes = KEYS.map(|k| put(&db, k, &empty.to_string()));
                let mut changed = empty.clone();
                changed[field] = value;
                let current = put(&db, KEYS[slot], &changed.to_string());
                let reject = || -> Result<(), String> { panic!("unexpected deletion") };
                assert!(guarded(&mut db, "new", &hashes, reject).is_err());
                hashes[slot] = current;
                assert!(guarded(&mut db, "new", &hashes, reject).is_err());
            }
        }
    }
}
