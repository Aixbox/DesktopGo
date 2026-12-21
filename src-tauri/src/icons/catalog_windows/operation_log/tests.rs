use super::*;
use std::fs;
use uuid::Uuid;

fn test_file() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("desktopgo-log-{}.json", Uuid::new_v4()))
}

fn item(path: &str) -> SnapshotIconItem {
    serde_json::from_value(serde_json::json!({
        "id": Uuid::new_v4().to_string(), "key": "key", "name": "private label",
        "path": path, "target_path": "https://example.org/?token=private",
        "launch_arguments": "--password private", "item_type": "shortcut"
    }))
    .unwrap()
}

#[test]
fn only_safe_local_paths_cross_the_log_boundary() {
    for path in [
        r"shell:AppsFolder\private",
        "https://example.org/?token=private",
        r"C:\test.exe --password private",
        r"C:\test.exe /token:private",
        r"\\server\private",
    ] {
        let record = Record::for_icon(&item(path), Action::Import);
        assert!(record.entry.path.is_none());
        assert!(!serde_json::to_string(&record).unwrap().contains("token"));
    }
    let mut shortcut = item(r"C:\data\icon-library-entries\private.lnk");
    shortcut.drag_out_source = r"C:\Docs\报告 - 2026.txt".into();
    let record = Record::for_icon(&shortcut, Action::Import);
    let value = serde_json::to_value(&record.entry).unwrap();
    assert_eq!(value["path"], shortcut.drag_out_source);
    assert!(value.get("icon").is_none());
    let json = serde_json::to_string(&record).unwrap();
    for field in ["private.lnk", "token", "password", "private label"] {
        assert!(!json.contains(field));
    }
}

#[test]
fn hiding_scrubs_previous_paths_and_hidden_deletion_has_no_identifiers() {
    let file = test_file();
    let original = Path::new(r"C:\Docs\before.txt");
    let mut icon = item(r"C:\Docs\after.txt");
    icon.id = "legacy:private-path".into();
    let batch = vec![
        Record::new(Action::Create, original),
        Record::for_icon(&icon, Action::Rename).with_paths(original, Path::new(&icon.path)),
        Record::new(Action::Create, Path::new(r"C:\Docs\public.txt")),
    ];
    update(&file, Some(batch), &[]).unwrap();
    assert!(!fs::read_to_string(&file).unwrap().contains(&icon.id));
    icon.hidden = true;
    let hidden = std::slice::from_ref(&icon);
    let mut stale = read(&file).unwrap();
    redact_hidden(&mut stale, hidden);
    assert!(stale[0].entry.private && stale[1].entry.private && !stale[2].entry.private);
    update(
        &file,
        Some(vec![Record::for_icon(&icon, Action::Hide)]),
        hidden,
    )
    .unwrap();
    let deleted = Record::for_icon(
        &icon,
        Action::Delete {
            saved: true,
            source: SourceResult::ManagedRemoved,
        },
    );
    update(&file, Some(vec![deleted]), &[]).unwrap();
    let raw = fs::read_to_string(&file).unwrap();
    assert!(raw.contains("public.txt"));
    for value in [
        "before.txt",
        "after.txt",
        &icon.id,
        "private label",
        "token",
        "password",
    ] {
        assert!(!raw.contains(value));
    }
    let visible = latest(read(&file).unwrap());
    let deletion = serde_json::to_value(&visible[0]).unwrap();
    assert_eq!(deletion["action"], "delete");
    assert_eq!(deletion["source"], "managedRemoved");
    assert_eq!(deletion["private"], true);
    fs::remove_file(file).unwrap();
}

#[test]
fn persists_concurrent_appends_bounds_history_and_clears() {
    let file = test_file();
    assert!(read(&file).unwrap().is_empty());
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                update(
                    &file,
                    Some(vec![Record::new(Action::Create, Path::new(r"C:\one.txt"))]),
                    &[],
                )
                .unwrap()
            });
        }
    });
    assert_eq!(read(&file).unwrap().len(), 8);
    let batch = (0..=LIMIT)
        .map(|i| {
            let mut record = Record::new(Action::Import, Path::new(r"C:\two.txt"));
            record.entry.at = i as u64;
            record
        })
        .collect();
    update(&file, Some(batch), &[]).unwrap();
    let records = read(&file).unwrap();
    assert_eq!(records.len(), LIMIT);
    let entries = latest(records);
    assert_eq!(entries[0].at, LIMIT as u64);
    assert_eq!(entries[LIMIT - 1].at, 1);
    update(&file, None, &[]).unwrap();
    assert!(read(&file).unwrap().is_empty());
    fs::remove_file(file).unwrap();
}

#[test]
fn malformed_log_is_not_silently_replaced_on_append() {
    let file = test_file();
    fs::write(&file, b"invalid").unwrap();
    assert!(read(&file).is_err());
    assert!(update(&file, Some(vec![]), &[]).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"invalid");
    update(&file, None, &[]).unwrap();
    assert!(read(&file).unwrap().is_empty());
    fs::remove_file(file).unwrap();
}
