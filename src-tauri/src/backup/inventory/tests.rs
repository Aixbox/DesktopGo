use super::*;
use crate::backup::references;
use serde_json::json;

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
fn missing_wrapper_is_captured_and_relocated_without_touching_source() {
    let source = tempfile::tempdir().unwrap();
    let stage = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let (root, mut expected) = fixture(source.path());
    let (new_root, _) = fixture(dest.path());
    let stage = stage.path();
    let manifest = capture(&root, stage).unwrap();
    let summary = references::inspect(stage, &manifest, false).unwrap();
    assert_eq!(
        (summary.icons, summary.external, summary.imported_files),
        (1, 1, 0)
    );
    let link = manifest.files.iter().find(|f| f.path == LINK).unwrap();
    assert!(link.size > 0);
    assert_eq!(
        link.sha256,
        Some(digest(&stage.join(LINK), link.size).unwrap())
    );
    references::relocate(stage, &new_root, &new_root.imports, &manifest).unwrap();
    assert!(!root.local.join("icon-library-entries").exists());
    assert_eq!(
        json::<Value>(&source.path().join(CATALOGS[0])).unwrap(),
        expected
    );
    expected["icons"][0]["path"] = json!(new_root.local.join("icon-library-entries/失效.lnk"));
    assert_eq!(json::<Value>(&stage.join(CATALOGS[0])).unwrap(), expected);
    assert_eq!(
        fs::read(stage.join("Local/icons/a.img")).unwrap(),
        b"cached"
    );
}

#[test]
fn never_rebuild_nested_or_escaping_paths() {
    let source = tempfile::tempdir().unwrap();
    let (root, mut catalog) = fixture(source.path());
    for tail in ["../outside.lnk", "child/link.lnk", "entry.url"] {
        let stage = tempfile::tempdir().unwrap();
        catalog["icons"][0]["path"] = json!(root.local.join("icon-library-entries").join(tail));
        fs::write(source.path().join(CATALOGS[0]), catalog.to_string()).unwrap();
        let manifest = capture(&root, stage.path()).unwrap();
        assert!(matches!(
            references::inspect(stage.path(), &manifest, false),
            Err(Error::Missing)
        ));
        assert!(!stage.path().join("Local/icon-library-entries").exists());
        assert!(!stage.path().join("Local/outside.lnk").exists());
    }
}

#[test]
fn existing_wrapper_is_preserved_and_missing_import_still_fails() {
    let source = tempfile::tempdir().unwrap();
    let stage = tempfile::tempdir().unwrap();
    let (root, mut catalog) = fixture(source.path());
    fs::create_dir(root.local.join("icon-library-entries")).unwrap();
    fs::write(source.path().join(LINK), b"original").unwrap();
    capture(&root, stage.path()).unwrap();
    assert_eq!(fs::read(stage.path().join(LINK)).unwrap(), b"original");
    catalog["icons"][0]["drag_out_source"] = json!(root.imports.join("missing.lnk"));
    fs::write(source.path().join(CATALOGS[0]), catalog.to_string()).unwrap();
    let stage = tempfile::tempdir().unwrap();
    let manifest = capture(&root, stage.path()).unwrap();
    assert!(matches!(
        references::inspect(stage.path(), &manifest, false),
        Err(Error::Missing)
    ));
}
