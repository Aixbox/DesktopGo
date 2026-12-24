use super::model::*;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::Path;

pub(super) fn read(path: &Path) -> Result<Connection> {
    safe(path)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        safe(Path::new(&name))?;
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    Ok(db)
}

// Keep this connection alive through collection: data_version detects commits
// from other connections (including WAL writers) across the full snapshot.
pub(super) fn snapshot(source: &Connection, path: &Path) -> Result<()> {
    let mut dest = Connection::open(path)?;
    let transaction = source.unchecked_transaction()?;
    {
        let backup = rusqlite::backup::Backup::new(&transaction, &mut dest)?;
        loop {
            match backup.step(512)? {
                rusqlite::backup::StepResult::Done => break,
                rusqlite::backup::StepResult::More => (),
                _ => return Err(Error::Busy),
            }
        }
    }
    transaction.commit()?;
    dest.execute_batch("PRAGMA journal_mode=DELETE;")?;
    Ok(())
}
pub(super) fn version(db: &Connection) -> Result<i64> {
    Ok(db.query_row("PRAGMA data_version", [], |r| r.get(0))?)
}

pub(super) fn validate(path: &Path) -> Result<u64> {
    let db = read(path)?;
    let bad: i64 = db.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE type NOT IN ('table','index')
         OR (type='table' AND name NOT IN ('kv_store','layout_versions','layout_performance',
            'sqlite_sequence','sqlite_stat1','sqlite_stat4'))
         OR upper(sql) LIKE '%VIRTUAL TABLE%'",
        [],
        |r| r.get(0),
    )?;
    if bad != 0 || db.query_row("PRAGMA integrity_check(1)", [], |r| r.get::<_, String>(0))? != "ok"
    {
        return Err(Error::Database);
    }
    db.prepare("SELECT key,value,updated_at FROM kv_store LIMIT 0")?;
    let key: i64 = db.query_row(
        "SELECT pk FROM pragma_table_info('kv_store') WHERE name='key'",
        [],
        |r| r.get(0),
    )?;
    if key != 1 {
        return Err(Error::Database);
    }
    db.prepare("SELECT id,scope,kind,name,payload,geometry_key,thumbnail,icon_count,created_at FROM layout_versions LIMIT 0")?;
    let history = db.query_row("SELECT count(*) FROM layout_versions", [], |r| r.get(0))?;
    let mut layouts = db.prepare(
        "SELECT value,1 FROM kv_store WHERE key IN (?1,?2)
        UNION ALL SELECT payload,0 FROM layout_versions",
    )?;
    let mut rows = layouts.query([
        "desktopgo.launchpad.layout.v1",
        "desktopgo.launchpad.layout.scroll.v1",
    ])?;
    while let Some(row) = rows.next()? {
        if row.get_ref(0)?.as_str().map_err(|_| Error::Database)?.len() as u64 > MAX_JSON {
            return Err(Error::Limit);
        }
        let raw: String = row.get(0)?;
        let v: Value = serde_json::from_str(&raw).map_err(|_| Error::Database)?;
        let version = v["version"].as_u64().unwrap_or_default();
        if !(1..=10).contains(&version)
            || !v["items"].is_array()
            || (version >= 2 && !v["slots"].is_array())
            || (version >= 3 && !v["dockKeys"].is_array())
        {
            return Err(Error::Database);
        }
        if row.get::<_, bool>(1)?
            && v["items"].as_array().is_some_and(|items| !items.is_empty())
            && !CATALOGS
                .iter()
                .any(|name| path.with_file_name(&name[6..]).is_file())
        {
            return Err(Error::Missing);
        }
    }
    Ok(history)
}
