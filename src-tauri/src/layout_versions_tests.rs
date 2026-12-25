use super::*;

#[test]
fn copy_and_save_check_the_source_in_its_own_mode() {
    let db = Connection::open_in_memory().unwrap();
    ensure_schema(&db).unwrap();
    db.execute_batch(
        "CREATE TABLE kv_store(key TEXT,value TEXT);
        INSERT INTO kv_store VALUES('desktopgo.launchpad.layout.scroll.v1','scroll-current');
        INSERT INTO layout_versions(id,scope,kind,payload) VALUES('a','paged','auto','old')",
    )
    .unwrap();
    SaveSource::Current
        .check(&db, SCOPE_SCROLL, "scroll-current")
        .unwrap();
    assert!(SaveSource::Current
        .check(&db, SCOPE_PAGED, "scroll-current")
        .is_err());
    let source = |revision| SaveSource::Version {
        id: "a".into(),
        revision,
    };
    source(0).check(&db, SCOPE_PAGED, "old").unwrap();
    assert!(source(0).check(&db, SCOPE_SCROLL, "old").is_err());
    assert!(source(1).check(&db, SCOPE_PAGED, "old").is_err());
    assert!(source(0).check(&db, SCOPE_PAGED, "changed").is_err());
}

#[test]
fn legacy_rows_are_scoped_and_history_cannot_be_mutated() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(CREATE_TABLES_SQL).unwrap();
    db.execute_batch("INSERT INTO layout_versions(id,scope,kind,payload) VALUES('old','scroll','saved','{}'),('past','paged','auto','{}')").unwrap();
    ensure_schema(&db).unwrap();
    ensure_schema(&db).unwrap();
    let expected = |mode: &str, revision| {
        Some(ExpectedVersion {
            scope: mode.into(),
            revision,
        })
    };
    assert!(mutate_saved(&db, "past", None, None).is_err());
    assert!(mutate_saved(&db, "past", Some("x"), expected("paged", 0)).is_err());
    assert!(mutate_saved(&db, "old", None, expected("paged", 0)).is_err());
    mutate_saved(&db, "old", Some("work"), expected("scroll", 0)).unwrap();
    assert!(mutate_saved(&db, "old", Some("stale"), expected("scroll", 0)).is_err());
    assert!(mutate_saved(&db, "old", None, expected("scroll", 0)).is_err());
    mutate_saved(&db, "old", None, expected("scroll", 1)).unwrap();
    assert!(mutate_saved(&db, "old", None, expected("scroll", 1)).is_err());
}

#[test]
fn pruning_never_removes_named_or_other_mode_versions() {
    let db = Connection::open_in_memory().unwrap();
    ensure_schema(&db).unwrap();
    for i in 0..55 {
        for (mode, kind) in [("paged", "auto"), ("scroll", "auto"), ("scroll", "saved")] {
            db.execute(
                "INSERT INTO layout_versions(id,scope,kind,payload) VALUES(?1,?2,?3,'{}')",
                params![format!("{mode}-{kind}-{i}"), mode, kind],
            )
            .unwrap();
        }
    }
    assert!(prune_versions(&db, "scroll", "saved").is_err());
    prune_versions(&db, "scroll", "auto").unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM layout_versions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 160);
}
