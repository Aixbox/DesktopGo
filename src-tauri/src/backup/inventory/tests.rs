use super::*;
use crate::backup::restore;
use serde_json::json;
use uuid::Uuid;

const LINK: &str = "Local/icon-library-entries/失效.lnk";

fn fixture(base: &Path) -> (Roots, Value) {
    let root = Roots {
        local: base.join("Local"),
        roaming: base.join("Roaming"),
        imports: base.join("Imported"),
        profile: "com.aixbox.desktopgo".into(),
        version: "1.1.0".into(),
    };
    fs::create_dir_all(root.local.join("icons")).unwrap();
    fs::create_dir_all(&root.roaming).unwrap();
    fs::write(base.join(SETTINGS), "{}").unwrap();
    fs::write(root.local.join("icons/a.img"), b"cached").unwrap();
    let db = rusqlite::Connection::open(base.join(DB)).unwrap();
    db.execute_batch("CREATE TABLE kv_store (key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);")
        .unwrap();
    crate::layout_versions::ensure_schema(&db).unwrap();
    let catalog = json!({"version":2, "icons":[{
        "id":"a", "key":"a", "name":"测试", "origin":"import", "item_type":"shortcut",
        "path":base.join(LINK), "target_path":base.join("gone.exe"), "drag_out_source":"",
        "working_directory":base, "launch_arguments":"--test", "icon":"icons/a.img"
    }]});
    fs::write(base.join(CATALOGS[0]), catalog.to_string()).unwrap();
    (root, catalog)
}

#[test]
fn managed_directory_roots_are_existing_icon_targets() {
    let source = tempfile::tempdir().unwrap();
    let (root, mut catalog) = fixture(source.path());
    let entries = root.local.join("icon-library-entries");
    fs::create_dir(&root.imports).unwrap();
    fs::create_dir(&entries).unwrap();
    fs::write(source.path().join(LINK), b"original").unwrap();
    for target in [&root.imports, &entries] {
        let target = target.to_string_lossy();
        for path in [target.to_string(), target.to_ascii_uppercase()] {
            catalog["icons"][0]["target_path"] = json!(path);
            fs::write(source.path().join(CATALOGS[0]), catalog.to_string()).unwrap();
            let stage = tempfile::tempdir().unwrap();
            let manifest = capture(&root, stage.path()).unwrap();
            let summary = references::inspect(stage.path(), &manifest, false).unwrap();
            assert_eq!(summary.external, 0);
            assert_eq!(
                json::<Value>(&stage.path().join(CATALOGS[0])).unwrap(),
                catalog
            );
        }
    }
}

#[test]
fn missing_wrapper_stays_missing_through_restore_and_next_capture() {
    let source = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let (root, mut expected) = fixture(source.path());
    let (new_root, _) = fixture(dest.path());
    let stage = tempfile::tempdir_in(&new_root.local).unwrap();
    let manifest = capture(&root, stage.path()).unwrap();
    let summary = references::inspect(stage.path(), &manifest, false).unwrap();
    assert_eq!(
        (summary.icons, summary.external, summary.imported_files),
        (1, 1, 0)
    );
    assert!(!manifest
        .files
        .iter()
        .any(|f| f.path.starts_with("Local/icon-library-entries")));
    assert!(!stage.path().join(LINK).exists());
    assert!(!root.local.join("icon-library-entries").exists());
    assert_eq!(
        json::<Value>(&source.path().join(CATALOGS[0])).unwrap(),
        expected
    );
    restore::schedule(&new_root, stage, manifest, false, Uuid::new_v4()).unwrap();
    assert!(restore::startup(&new_root).unwrap().unwrap().success);
    assert!(!dest.path().join(LINK).exists());
    expected["icons"][0]["path"] = json!(new_root.local.join("icon-library-entries/失效.lnk"));
    assert_eq!(
        json::<Value>(&dest.path().join(CATALOGS[0])).unwrap(),
        expected
    );
    assert_eq!(
        fs::read(dest.path().join("Local/icons/a.img")).unwrap(),
        b"cached"
    );
    let second = tempfile::tempdir().unwrap();
    let manifest = capture(&new_root, second.path()).unwrap();
    references::inspect(second.path(), &manifest, false).unwrap();
    assert!(!second.path().join(LINK).exists());
}

#[test]
fn missing_imports_are_relocated_without_binding_to_existing_entries() {
    let source = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let (root, mut catalog) = fixture(source.path());
    let (new_root, _) = fixture(dest.path());
    let custom = source.path().join("custom");
    fs::write(
        source.path().join(SETTINGS),
        json!({"importedFilesDirectory":custom}).to_string(),
    )
    .unwrap();
    catalog["icons"][0]["drag_out_source"] = json!(custom.join("gone.lnk"));
    catalog["icons"][0]["target_path"] = json!(root.imports.join("gone.exe"));
    fs::write(source.path().join(CATALOGS[0]), catalog.to_string()).unwrap();
    fs::create_dir(new_root.local.join("icon-library-entries")).unwrap();
    fs::write(dest.path().join(LINK), b"unrelated").unwrap();
    let stage = tempfile::tempdir_in(&new_root.local).unwrap();
    let manifest = capture(&root, stage.path()).unwrap();
    restore::schedule(&new_root, stage, manifest, false, Uuid::new_v4()).unwrap();
    assert!(restore::startup(&new_root).unwrap().unwrap().success);
    let restored: Value = json(&dest.path().join(CATALOGS[0])).unwrap();
    for field in ["path", "drag_out_source", "target_path"] {
        let path = Path::new(restored["icons"][0][field].as_str().unwrap());
        assert!(path.starts_with(dest.path()));
        assert!(!path.exists());
    }
    assert_eq!(fs::read(dest.path().join(LINK)).unwrap(), b"unrelated");
    let next = tempfile::tempdir().unwrap();
    let m = capture(&new_root, next.path()).unwrap();
    references::inspect(next.path(), &m, false).unwrap();
}

#[test]
fn absent_reference_does_not_excuse_an_unsafe_path_or_missing_protection_or_image() {
    let source = tempfile::tempdir().unwrap();
    let (root, mut catalog) = fixture(source.path());
    for (field, value) in [("hidden", json!(true)), ("icon", json!("icons/lost.img"))] {
        let stage = tempfile::tempdir().unwrap();
        let mut invalid = catalog.clone();
        invalid["icons"][0][field] = value;
        fs::write(source.path().join(CATALOGS[0]), invalid.to_string()).unwrap();
        let manifest = capture(&root, stage.path()).unwrap();
        assert!(matches!(
            references::inspect(stage.path(), &manifest, false),
            Err(Error::Missing)
        ));
    }
    catalog["icons"][0]["path"] = json!(root.local.join("icon-library-entries/../outside.lnk"));
    fs::write(source.path().join(CATALOGS[0]), catalog.to_string()).unwrap();
    assert!(matches!(
        capture(&root, tempfile::tempdir().unwrap().path()),
        Err(Error::UnsafePath)
    ));
}

#[test]
fn existing_wrapper_is_preserved_and_cannot_be_omitted_or_corrupted() {
    let source = tempfile::tempdir().unwrap();
    let (root, _) = fixture(source.path());
    let stage = tempfile::tempdir_in(&root.local).unwrap();
    fs::create_dir(root.local.join("icon-library-entries")).unwrap();
    fs::write(source.path().join(LINK), b"original").unwrap();
    let manifest = capture(&root, stage.path()).unwrap();
    references::inspect(stage.path(), &manifest, false).unwrap();
    assert_eq!(fs::read(stage.path().join(LINK)).unwrap(), b"original");
    let mut omitted = manifest.clone();
    omitted.files.retain(|f| f.path != LINK);
    assert!(matches!(
        references::inspect(stage.path(), &omitted, false),
        Err(Error::Missing)
    ));
    fs::write(stage.path().join(LINK), b"tampered").unwrap();
    assert!(matches!(
        restore::schedule(&root, stage, manifest, false, Uuid::new_v4()),
        Err(Error::Corrupt)
    ));
}
