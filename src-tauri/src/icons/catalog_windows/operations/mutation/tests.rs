use super::*;
use std::fs;
use SourceResult::*;

fn test_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("desktopgo-delete-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    dir
}

fn item(path: &Path) -> SnapshotIconItem {
    serde_json::from_value(serde_json::json!({
        "id": "test", "key": "test", "name": "test", "item_type": "file",
        "path": path, "target_path": path
    }))
    .unwrap()
}

fn all() -> DeletePolicy {
    DeletePolicy {
        preserve: false,
        all: true,
        new: false,
    }
}

#[test]
fn skips_virtual_entries_and_only_recycles_selected_sources() {
    let dir = test_dir();
    let managed = dir.join("managed");
    fs::create_dir(&managed).unwrap();
    let document = dir.join("document.txt");
    let shortcut = managed.join("document.lnk");
    let imported = dir.join("imported.txt");
    for path in [&document, &shortcut, &imported] {
        fs::write(path, []).unwrap();
    }
    let mut items = vec![
        item(&document),
        item(&shortcut),
        item(Path::new("https://example.org")),
        item(Path::new(r"shell:AppsFolder\App")),
        item(Path::new("")),
        item(&imported),
    ];
    for entry in &mut items[..5] {
        entry.origin = "new".into();
    }
    let (outcomes, result) = delete_items(
        &items,
        &managed,
        |_| Ok(()),
        || DeletePolicy {
            all: false,
            new: true,
            preserve: false,
        },
        |paths| {
            assert_eq!(paths, std::slice::from_ref(&document));
            fs::remove_file(&document).unwrap();
            Ok(())
        },
    );
    result.unwrap();
    assert_eq!(
        outcomes,
        [Recycled, ManagedRemoved, Skipped, Skipped, Skipped, Kept]
    );
    assert!(imported.exists());
    assert!(!shortcut.exists());
    // A later snapshot write failure must not undo the observed filesystem results.
    let failed = serde_json::to_value(deletion_records(&items, outcomes, false)).unwrap();
    assert_eq!(failed[0]["entry"]["saved"], false);
    assert_eq!(failed[0]["entry"]["source"], "recycled");
    assert_eq!(failed[1]["entry"]["source"], "managedRemoved");
    assert_eq!(failed[5]["entry"]["source"], "kept");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn preserve_source_files_overrides_both_switches() {
    let dir = test_dir();
    let source = dir.join("new.txt");
    fs::write(&source, []).unwrap();
    let mut entry = item(&source);
    entry.origin = "new".into();
    let (outcomes, result) = delete_items(
        &[entry],
        &dir.join("managed"),
        |_| Ok(()),
        || DeletePolicy {
            preserve: true,
            all: true,
            new: true,
        },
        |_| panic!("unexpected recycle"),
    );
    result.unwrap();
    assert_eq!(outcomes, [Kept]);
    assert!(source.exists());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn an_aborted_batch_does_not_report_success_for_missing_or_remaining_files() {
    let dir = test_dir();
    let items = ["gone", "remains", "absent"].map(|name| item(&dir.join(name)));
    for entry in &items[..2] {
        fs::write(&entry.path, []).unwrap();
    }
    let (outcomes, result) = delete_items(
        &items,
        &dir.join("managed"),
        |_| Ok(()),
        all,
        |paths| {
            fs::remove_file(&paths[0]).unwrap();
            Err("aborted".into())
        },
    );
    result.unwrap();
    assert_eq!(outcomes, [Unconfirmed, RecycleFailed, Missing]);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn cleanup_failure_keeps_partial_effects_without_recycling() {
    let dir = test_dir();
    let items = ["one.lnk", "two.lnk"].map(|name| item(&dir.join(name)));
    for entry in &items {
        fs::write(&entry.path, []).unwrap();
    }
    let (outcomes, result) = delete_items(
        &items,
        &dir,
        |_| Err("cache busy".into()),
        all,
        |_| panic!("unexpected recycle"),
    );
    assert!(result.is_err());
    assert_eq!(outcomes, [ManagedRemoved, Kept]);
    assert!(Path::new(&items[1].path).exists());
    fs::remove_dir_all(dir).unwrap();
}
