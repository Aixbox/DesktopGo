use super::*;
use rusqlite::OpenFlags;
use serde_json::json;

fn open() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    initialize(&db);
    db
}
fn initialize(db: &Connection) {
    db.execute_batch("CREATE TABLE kv_store(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL,updated_at INTEGER NOT NULL DEFAULT 0)").unwrap();
}
fn set(db: &Connection, key: &str, raw: &str) {
    db.execute(
        "INSERT OR REPLACE INTO kv_store(key,value) VALUES(?1,?2)",
        [key, raw],
    )
    .unwrap();
}
fn pair(db: &Connection) -> [Option<String>; 2] {
    [PAGED, SCROLL].map(|key| {
        db.query_row("SELECT value FROM kv_store WHERE key=?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .unwrap()
    })
}
fn entry(rev: u64) -> Value {
    json!({"expected":{"state":"present","raw":reset_payload(rev),"integrity":EMPTY},"payload":reset_payload(rev+1)})
}
fn missing() -> Value {
    json!({"expected":{"state":"missing"},"payload":reset_payload(1)})
}
fn request(paged: Value, scroll: Value) -> Value {
    json!({"action":"resetLayouts","paged":paged,"scroll":scroll})
}
fn apply(db: &mut Connection, body: Value) -> Result<(), String> {
    let Batch::Reset(reset) = decode(body)? else {
        return Err("Legacy".into());
    };
    commit(db, &reset)
}

#[test]
fn only_the_explicit_pair_uses_the_controlled_path() {
    let Batch::Legacy(legacy) = decode(json!([{"key":"theme","payload":"1"}])).unwrap() else {
        panic!()
    };
    assert_eq!(legacy[0].key, "theme");
    assert!(matches!(decode(json!([])), Ok(Batch::Legacy(_))));
    let mut invalid = request(missing(), missing());
    invalid["scroll"]["key"] = json!("other");
    assert!(decode(invalid).is_err());
    assert!(decode(json!({"action":"resetLayouts","paged":missing()})).is_err());
    assert!(decode(request(json!({"payload":"{}"}), missing())).is_err());
    assert!(decode(request(json!({"expected":null,"payload":"{}"}), missing())).is_err());
}

#[test]
fn initializes_missing_rows_and_advances_each_mode_once() {
    assert_eq!(checksum(EMPTY), "04141cfe");
    let mut db = open();
    set(&db, SCROLL, &reset_payload(7));
    let body = request(missing(), entry(7));
    apply(&mut db, body.clone()).unwrap();
    assert_eq!(pair(&db), [Some(reset_payload(1)), Some(reset_payload(8))]);
    assert!(apply(&mut db, body).is_err());
    assert_eq!(pair(&db), [Some(reset_payload(1)), Some(reset_payload(8))]);
}

#[test]
fn accepts_the_frontend_utf16_checksum_for_non_ascii_layout_data() {
    let mut db = open();
    let raw = r#"{"version":10,"items":[{"type":"icon","key":"工具🌿"}],"slots":["工具🌿"],"dockKeys":[],"revision":7,"checksum":"eb59496a"}"#;
    let integrity = r#"{"version":10,"items":[{"type":"icon","key":"工具🌿"}],"slots":["工具🌿"],"dockKeys":[]}"#;
    let mut old = entry(7);
    old["expected"] = json!({"state":"present","raw":raw,"integrity":integrity});
    set(&db, PAGED, raw);
    apply(&mut db, request(old, missing())).unwrap();
    assert_eq!(pair(&db), [Some(reset_payload(8)), Some(reset_payload(1))]);
}

#[test]
fn missing_is_not_revision_zero_or_an_empty_string() {
    for raw in [String::new(), reset_payload(0)] {
        let mut db = open();
        set(&db, PAGED, &raw);
        assert!(apply(&mut db, request(missing(), missing())).is_err());
        assert_eq!(pair(&db), [Some(raw), None]);
    }
    let mut db = open();
    assert!(apply(&mut db, request(entry(0), missing())).is_err());
    assert_eq!(pair(&db), [None, None]);
}

#[test]
fn simultaneous_connection_same_revision_change_cancels_both_writes() {
    let uri = format!("file:{}?mode=memory&cache=shared", uuid::Uuid::new_v4());
    let flags = OpenFlags::SQLITE_OPEN_URI
        | OpenFlags::SQLITE_OPEN_READ_WRITE
        | OpenFlags::SQLITE_OPEN_CREATE;
    let mut db = Connection::open_with_flags(&uri, flags).unwrap();
    initialize(&db);
    let mut other = Connection::open_with_flags(&uri, flags).unwrap();
    db.busy_timeout(std::time::Duration::ZERO).unwrap();
    set(&db, PAGED, &reset_payload(3));
    set(&db, SCROLL, &reset_payload(6));
    let body = request(entry(3), entry(6));
    let edited = r#"{"version":10,"items":[{"key":"a","type":"icon"}],"slots":["a"],"dockKeys":[],"revision":6,"checksum":"48ab7dd0"}"#;
    let writer = other
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    set(&writer, SCROLL, edited);
    assert!(apply(&mut db, body.clone()).is_err());
    assert_eq!(pair(&writer), [Some(reset_payload(3)), Some(edited.into())]);
    writer.commit().unwrap();
    assert_eq!(apply(&mut db, body), Err(CONFLICT.into()));
    assert_eq!(pair(&db), [Some(reset_payload(3)), Some(edited.into())]);
}

#[test]
fn second_write_error_or_silent_skip_rolls_back_first() {
    for operation in ["ABORT,'fail'", "IGNORE"] {
        let mut db = open();
        set(&db, PAGED, &reset_payload(3));
        db.execute_batch(&format!("CREATE TRIGGER reject_second BEFORE INSERT ON kv_store WHEN NEW.key='{SCROLL}' BEGIN SELECT RAISE({operation}); END;")).unwrap();
        assert!(apply(&mut db, request(entry(3), missing())).is_err());
        assert_eq!(pair(&db), [Some(reset_payload(3)), None]);
    }
}

#[test]
fn matching_but_invalid_baselines_and_noncanonical_replacements_are_rejected() {
    let mut db = open();
    set(&db, PAGED, &reset_payload(1));
    for raw in [
        "bad".into(),
        reset_payload(1).replace("04141cfe", "00000000"),
        reset_payload(1).replace("\"version\":10", "\"version\":9"),
        reset_payload(1).replace("\"slots\":[]", "\"slots\":[null]"),
    ] {
        set(&db, SCROLL, &raw);
        let mut invalid = entry(1);
        invalid["expected"]["raw"] = json!(raw);
        assert!(apply(&mut db, request(entry(1), invalid)).is_err());
        assert_eq!(pair(&db), [Some(reset_payload(1)), Some(raw)]);
    }
    set(&db, SCROLL, &reset_payload(1));
    for changed in [
        reset_payload(3),
        reset_payload(2).replace("04141cfe", "00000000"),
        "{}".into(),
    ] {
        let mut invalid = entry(1);
        invalid["payload"] = json!(changed);
        assert!(apply(&mut db, request(entry(1), invalid)).is_err());
        assert_eq!(pair(&db), [Some(reset_payload(1)), Some(reset_payload(1))]);
    }
}
