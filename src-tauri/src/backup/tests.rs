use super::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::io::Write;

struct Fixture {
    _dir: TempDir,
    root: Roots,
    custom: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let root = Roots {
            local: path.join("Local"),
            roaming: path.join("Roaming"),
            imports: path.join("安装/Imported Files"),
            profile: RELEASE.into(),
            version: "1.1.0".into(),
        };
        let custom = path.join("自定义");
        for dir in [&root.local, &root.roaming, &root.imports, &custom] {
            fs::create_dir_all(dir).unwrap();
        }
        let fixture = Self {
            _dir: dir,
            root,
            custom,
        };
        fixture.populate();
        fixture
    }
    fn put(&self, rel: &str, data: impl AsRef<[u8]>) {
        let path = self.root.profile_path(rel).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, data).unwrap();
    }
    fn get(&self, rel: &str) -> Vec<u8> {
        fs::read(self.root.profile_path(rel).unwrap()).unwrap()
    }
    fn value(&self, rel: &str) -> Value {
        serde_json::from_slice(&self.get(rel)).unwrap()
    }
    fn populate(&self) {
        self.put(
            SETTINGS,
            json!({"importedFilesDirectory":self.custom,"launchpadBackgroundImage":"fixture"})
                .to_string(),
        );
        for name in STORES.iter().skip(1) {
            self.put(&format!("Roaming/{name}"), r#"{"value":"fake-only-本地"}"#);
        }
        self.put("Local/icons/library/id.img", b"image");
        self.put("Local/icon-library-entries/entry.lnk", b"shortcut");
        self.put("Local/background-original.png", b"picture");
        self.put(
            "Local/hidden-icons.phc",
            b"$argon2id$v=19$m=19456,t=2,p=1$YWJjZGVmZ2hpamts$YWJjZGVmZ2hpamts",
        );
        self.put("Local/operation-log.json", "[]");
        fs::create_dir_all(self.root.imports.join("目录/空")).unwrap();
        fs::write(self.root.imports.join("目录/应用.exe"), b"fixture").unwrap();
        fs::write(self.root.imports.join("快捷.lnk"), b"fixture link").unwrap();
        fs::write(self.custom.join("站点.url"), b"fixture url").unwrap();
        fs::write(self.custom.join("unrelated.txt"), b"not managed").unwrap();
        let mut first = icon("a", &self.root.imports.join("快捷.lnk"));
        first["hidden"] = true.into();
        first["icon"] = "icons/library/id.img".into();
        let mut custom = icon("b", &self.root.local.join("icon-library-entries/entry.lnk"));
        custom["drag_out_source"] = json!(self.custom.join("站点.url"));
        self.put(CATALOGS[0],json!({"version":2,"icons":[first,custom,icon("c",&self.custom.with_file_name("external.exe"))]}).to_string());
        create_db(&self.root.profile_path(DB).unwrap());
    }
}
fn icon(id: &str, path: &Path) -> Value {
    json!({"id":id,"name":"测试","key":id,"path":path,"target_path":"","item_type":"shortcut"})
}
fn layout() -> String {
    json!({"version":10,"items":[{"type":"folder","name":"文件夹","size":"big","id":"f","children":["a","b"]},{"type":"icon","key":"c"}],"slots":[null,"folder:f"],"placements":[{"id":"folder:f","row":2,"col":1,"page":0}],"scrollGroups":[{"id":"s","itemIds":["folder:f"]}],"revision":6,"dockKeys":["c"]}).to_string()
}
fn create_db(path: &Path) {
    let db = Connection::open(path).unwrap();
    db.execute_batch("CREATE TABLE kv_store (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER DEFAULT 0);").unwrap();
    crate::layout_versions::ensure_schema(&db).unwrap();
    for key in [
        "desktopgo.launchpad.layout.v1",
        "desktopgo.launchpad.layout.scroll.v1",
    ] {
        db.execute(
            "INSERT INTO kv_store(key,value) VALUES(?1,?2)",
            [key, &layout()],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO layout_versions(id,scope,kind,payload) VALUES('a','paged','saved',?1)",
        [layout()],
    )
    .unwrap();
    for key in ["search.history", "ai.sessions", "ai.knowledge"] {
        db.execute(
            "INSERT INTO kv_store(key,value) VALUES(?1,'原始数据')",
            [key],
        )
        .unwrap();
    }
}

fn check_plain_zip(f: &Fixture, path: &Path) {
    use std::io::Read;
    let mut zip = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    for index in 0..zip.len() {
        assert!(!zip.by_index(index).unwrap().encrypted());
    }
    let mut bytes = Vec::new();
    zip.by_name("Roaming/aiConfig.json")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, f.get("Roaming/aiConfig.json"));
    assert!(zip.by_name("Imported/0/目录/空/").unwrap().is_dir());
    assert!(zip.by_name("Roaming/dev/settings.json").is_err());
}

#[test]
fn zip_roundtrip_relocates_while_retaining_layout_and_safety_copy() {
    let source = Fixture::new();
    let dest = Fixture::new();
    let file = source._dir.path().join("backup.zip");
    fs::create_dir_all(source.root.roaming.join("dev")).unwrap();
    fs::write(source.root.roaming.join("dev/settings.json"), "private").unwrap();
    let db = Connection::open(source.root.profile_path(DB).unwrap()).unwrap();
    let folders =
        json!({"folders":[{"path":source.root.imports.join("目录")},{"path":"external"}]});
    db.execute(
        "INSERT INTO kv_store(key,value) VALUES('search.bestMatchFolders',?1)",
        [folders.to_string()],
    )
    .unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL; INSERT INTO kv_store(key,value) VALUES('live','wal');",
    )
    .unwrap();
    let saved = archive::create(&source.root, &file).unwrap();
    let summary = saved.summary;
    assert_eq!(
        (summary.icons, summary.imported_files, summary.history),
        (3, 3, 1)
    );
    check_plain_zip(&source, &file);
    dest.put(SETTINGS, r#"{"changed":true}"#);
    fs::write(dest.root.imports.join("快捷.lnk"), b"keep").unwrap();
    let (preview, review) = prepare(&dest.root, &file).unwrap();
    assert!(!review.summary.legacy);
    assert_eq!(review.summary.external, 1);
    let id = preview.id;
    confirm(&dest.root, preview).unwrap();
    assert_eq!(dest.value(SETTINGS)["changed"], true);
    let notice = restore::startup(&dest.root).unwrap().unwrap();
    assert!(notice.success, "{:?}", notice.error);
    assert_eq!(dest.value(SETTINGS)["launchpadBackgroundImage"], "fixture");
    check_icons(&source, &dest);
    check_database(&dest.root);
    let safety = restore::safety_path(&dest.root, id);
    assert_eq!(safety.extension().unwrap(), "zip");
    check_plain_zip(&dest, &safety);
    let (saved, _) = prepare(&dest.root, &safety).unwrap();
    assert_eq!(
        json::<Value>(&saved.stage.path().join(SETTINGS)).unwrap()["changed"],
        true
    );
}
fn check_icons(source: &Fixture, dest: &Fixture) {
    let icons = dest.value(CATALOGS[0])["icons"].clone();
    assert_eq!(icons[0]["id"], "a");
    assert_eq!(icons[0]["hidden"], true);
    let shortcut = Path::new(icons[0]["path"].as_str().unwrap());
    assert_eq!(fs::read(shortcut).unwrap(), b"fixture link");
    assert_eq!(
        fs::read(dest.root.imports.join("快捷.lnk")).unwrap(),
        b"keep"
    );
    let parent = shortcut.parent().unwrap();
    assert!(parent.join("目录/空").is_dir());
    assert_eq!(fs::read(parent.join("目录/应用.exe")).unwrap(), b"fixture");
    assert_eq!(
        fs::read(icons[1]["drag_out_source"].as_str().unwrap()).unwrap(),
        b"fixture url"
    );
    assert!(!parent.parent().unwrap().join("1/unrelated.txt").exists());
    assert_eq!(
        icons[2]["path"],
        source.value(CATALOGS[0])["icons"][2]["path"]
    );
}
fn check_database(root: &Roots) {
    let db = database::read(&root.profile_path(DB).unwrap()).unwrap();
    let count = |value: &str| {
        db.query_row(
            "SELECT count(*) FROM kv_store WHERE value=?1",
            [value],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    assert_eq!(count(&layout()), 2);
    assert_eq!(count("wal"), 1);
    assert_eq!(count("原始数据"), 3);
    let raw: String = db
        .query_row(
            "SELECT value FROM kv_store WHERE key='search.bestMatchFolders'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let folders: Value = serde_json::from_str(&raw).unwrap();
    let restored = Path::new(folders["folders"][0]["path"].as_str().unwrap());
    assert!(restored.starts_with(&root.imports) && restored.join("应用.exe").is_file());
    assert_eq!(folders["folders"][1]["path"], "external");
    assert_eq!(
        db.query_row("SELECT payload FROM layout_versions", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        layout()
    );
}

fn manual(f: &Fixture, corrupt: bool) -> PathBuf {
    use sha2::{Digest, Sha256};
    use zip::write::SimpleFileOptions;
    let path = f._dir.path().join("manual.zip");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let opts = SimpleFileOptions::default();
    let mut files = serde_json::Map::new();
    let original = closure_catalog(f);
    let pairs = [
        (DB, f.get(DB)),
        (SETTINGS, f.get(SETTINGS)),
        (CATALOGS[0], original),
        ("Roaming/aiConfig.json", f.get("Roaming/aiConfig.json")),
        ("Local/icons/library/id.img", b"icon".to_vec()),
        ("Local/background-original.png", b"picture".to_vec()),
        ("Local/icon-library-entries/entry.lnk", b"link".to_vec()),
        ("Install/Imported Files/快捷.lnk", b"shortcut".to_vec()),
        ("Install/Imported Files/目录/应用.exe", b"program".to_vec()),
    ];
    for (name, data) in pairs {
        zip.start_file(name, opts).unwrap();
        zip.write_all(&data).unwrap();
        files.insert(name.into(), format!("{:x}", Sha256::digest(&data)).into());
    }
    if corrupt {
        files.insert(DB.into(), "0".repeat(64).into());
    }
    let manifest = json!({"product":"DesktopGo","release":"1.0.9","time":"2026-01-02T12:34:56+08:00","sources":{"Roaming":f.root.roaming,"Local":f.root.local,"Install":f.root.imports.parent().unwrap()},"icons":3,"folders":1,"dock":1,"inFolders":2,"grid":"8x6","layoutHistory":1,"layoutVersion":10,"revision":6,"layoutKey":"desktopgo.launchpad.layout.v1","importedFiles":2,"files":files});
    zip.start_file("manifest.json", opts).unwrap();
    zip.write_all(manifest.to_string().as_bytes()).unwrap();
    zip.finish().unwrap();
    path
}
fn closure_catalog(f: &Fixture) -> Vec<u8> {
    let mut catalog = f.value(CATALOGS[0]);
    catalog["icons"][0]["hidden"] = false.into();
    catalog["icons"][1]["drag_out_source"] = "".into();
    serde_json::to_vec(&catalog).unwrap()
}
#[test]
fn manual_release_is_checked_and_relocated_without_following_shortcuts() {
    let f = Fixture::new();
    let target = Fixture::new();
    let path = manual(&f, true);
    assert!(matches!(prepare(&target.root, &path), Err(Error::Corrupt)));
    let path = manual(&f, false);
    let mut dev = target.root.clone();
    dev.profile.push_str(".dev");
    assert!(matches!(prepare(&dev, &path), Err(Error::Profile)));
    let (preview, review) = prepare(&target.root, &path).unwrap();
    assert!(review.summary.legacy);
    assert_eq!(review.summary.imported_files, 2);
    fs::remove_file(path).unwrap();
    restore::schedule(
        &target.root,
        preview.stage,
        preview.manifest,
        true,
        review.id,
    )
    .unwrap();
    let outcome = restore::startup(&target.root).unwrap().unwrap();
    assert!(outcome.success, "{:?}", outcome.error);
    let catalog = target.value(CATALOGS[0]);
    assert_eq!(
        fs::read(catalog["icons"][0]["path"].as_str().unwrap()).unwrap(),
        b"shortcut"
    );
    assert_eq!(
        fs::read(catalog["icons"][1]["path"].as_str().unwrap()).unwrap(),
        b"link"
    );
    assert_eq!(
        target.get("Roaming/aiConfig.json"),
        f.get("Roaming/aiConfig.json")
    );
}

#[test]
fn unsafe_duplicate_missing_and_oversized_entries_fail_before_install() {
    for path in [
        "Roaming/../settings.json",
        "Local/dev/app_state.db",
        "Local/icons/CON.txt",
        "Imported/0/secret:stream",
        "Imported/0/C:/escape",
        "Imported/0/a. ",
        "Imported/0/X~1",
        "Local/icons/a\\b",
        "/Roaming/x.json",
        "Imported/0/../../test",
    ] {
        assert_eq!(validate_name(path, false), Err(Error::UnsafePath), "{path}");
    }
    let mut names = Names::default();
    names.add("Imported/0/Test", false).unwrap();
    assert!(names.add("Imported/0/test", false).is_err());
    assert!(names.add("Imported/0/Test/secret", false).is_err());
    let f = Fixture::new();
    let stage = tempfile::tempdir().unwrap();
    let mut m = inventory::capture(&f.root, stage.path()).unwrap();
    m.files[0].size = u64::MAX;
    assert_eq!(m.check(RELEASE), Err(Error::Limit));
    m.files.remove(0);
    assert_eq!(m.check(RELEASE), Err(Error::Missing));
    fs::write(stage.path().join(DB), "not sqlite").unwrap();
    assert_eq!(
        database::validate(&stage.path().join(DB)),
        Err(Error::Database)
    );
}

#[test]
fn zip64_import_checks_the_file_hashes_even_when_the_zip_crc_is_valid() {
    use zip::write::SimpleFileOptions;
    let f = Fixture::new();
    let stage = tempfile::tempdir().unwrap();
    let manifest = inventory::capture(&f.root, stage.path()).unwrap();
    let path = f._dir.path().join("large.ZIP");
    let pack = || {
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        // Exercise the same footer as a >4 GiB archive with a small fixture.
        zip.set_zip64_comment(Some(""));
        let options = SimpleFileOptions::default().large_file(true);
        zip.start_file("manifest.json", options).unwrap();
        serde_json::to_writer(&mut zip, &manifest).unwrap();
        for item in &manifest.files {
            if item.sha256.is_some() {
                zip.start_file(&item.path, options).unwrap();
                zip.write_all(&fs::read(stage.path().join(&item.path)).unwrap())
                    .unwrap();
            } else {
                zip.add_directory(item.path.as_str(), SimpleFileOptions::default())
                    .unwrap();
            }
        }
        zip.finish().unwrap();
    };
    pack();
    let (_, review) = prepare(&f.root, &path).unwrap();
    assert!(!review.summary.legacy);
    let mut other = f.root.clone();
    other.profile.push_str(".dev");
    assert!(matches!(prepare(&other, &path), Err(Error::Profile)));

    fs::write(
        stage.path().join("Local/background-original.png"),
        b"changed",
    )
    .unwrap();
    pack();
    assert!(matches!(prepare(&f.root, &path), Err(Error::Corrupt)));
    assert_eq!(f.get("Local/background-original.png"), b"picture");
}

#[test]
fn truncation_cancel_and_staging_changes_never_replace_data() {
    let f = Fixture::new();
    let path = f._dir.path().join("file.zip");
    archive::create(&f.root, &path).unwrap();
    f.put(SETTINGS, "{\"after\":true}");
    let (preview, _) = prepare(&f.root, &path).unwrap();
    let staged = preview.stage.path().to_owned();
    drop(preview);
    assert!(!staged.exists());
    let (preview, _) = prepare(&f.root, &path).unwrap();
    fs::write(preview.stage.path().join(SETTINGS), "{}").unwrap();
    assert!(
        restore::schedule(&f.root, preview.stage, preview.manifest, false, preview.id).is_err()
    );
    let mut bytes = fs::read(&path).unwrap();
    bytes.pop();
    fs::write(&path, &bytes).unwrap();
    assert!(prepare(&f.root, &path).is_err());
    assert_eq!(f.value(SETTINGS)["after"], true);
    f.put(SETTINGS, "{bad");
    assert!(archive::create(&f.root, &path).is_err());
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn startup_after_interruption_rolls_back_old_database_sidecars_and_settings() {
    let source = Fixture::new();
    let dest = Fixture::new();
    let stage = tempfile::tempdir_in(&dest.root.local).unwrap();
    let m = inventory::capture(&source.root, stage.path()).unwrap();
    dest.put(SETTINGS, "{\"original\":true}");
    let db = dest.get(DB);
    fs::write(dest.root.local.join("app_state.db-wal"), b"sidecar").unwrap();
    restore::schedule(&dest.root, stage, m, false, Uuid::new_v4()).unwrap();
    restore::simulate_interruption(&dest.root);
    assert!(dest.value(SETTINGS)["original"].is_null());
    assert!(!restore::startup(&dest.root).unwrap().unwrap().success);
    assert_eq!(dest.value(SETTINGS)["original"], true);
    assert_eq!(dest.get(DB), db);
    assert_eq!(
        fs::read(dest.root.local.join("app_state.db-wal")).unwrap(),
        b"sidecar"
    );
    assert!(restore::startup(&dest.root).unwrap().is_none());
}

#[test]
fn previously_configured_folder_and_move_log_only_collect_referenced_sources() {
    let f = Fixture::new();
    let former = f.custom.join("旧目录");
    fs::create_dir_all(former.join("空白")).unwrap();
    fs::write(former.join("内容.txt"), "记录").unwrap();
    let mut snapshot = f.value(CATALOGS[0]);
    snapshot["icons"][1]["drag_out_source"] = json!(former);
    snapshot["icons"][1]["target_path"] = json!(former);
    f.put(CATALOGS[0], snapshot.to_string());
    f.put(
        SETTINGS,
        json!({"previousImportedFilesDirectories":[f.custom]}).to_string(),
    );
    let stage = tempfile::tempdir().unwrap();
    let m = inventory::capture(&f.root, stage.path()).unwrap();
    assert!(stage.path().join("Imported/1/旧目录/空白").is_dir());
    assert!(stage.path().join("Imported/1/旧目录/内容.txt").is_file());
    assert!(!m
        .files
        .iter()
        .any(|f| f.path.ends_with("unrelated.txt") || f.path.ends_with("站点.url")));
    use sha2::{Digest, Sha256};
    let key = format!("{:x}", Sha256::digest(b"b"));
    f.put(SETTINGS, "{}");
    f.put(
        "Local/operation-log.json",
        json!([{"icon":key,"entry":{"action":"moveIn","path":former}}]).to_string(),
    );
    let second = tempfile::tempdir().unwrap();
    let by_log = inventory::capture(&f.root, second.path()).unwrap();
    assert_eq!(by_log.imports, m.imports);
}

#[test]
fn failed_install_reverts_an_already_replaced_database() {
    let source = Fixture::new();
    let dest = Fixture::new();
    let stage = tempfile::tempdir_in(&dest.root.local).unwrap();
    let m = inventory::capture(&source.root, stage.path()).unwrap();
    let old = dest.get(DB);
    dest.put(SETTINGS, "{\"keep\":123}");
    let blocked = dest._dir.path().join("locked");
    fs::write(&blocked, b"not a folder").unwrap();
    let root = Roots {
        imports: blocked,
        ..dest.root.clone()
    };
    restore::schedule(&root, stage, m, false, Uuid::new_v4()).unwrap();
    let notice = restore::startup(&root).unwrap().unwrap();
    assert!(!notice.success);
    assert_eq!(dest.get(DB), old);
    assert_eq!(dest.value(SETTINGS)["keep"], 123);
}

#[test]
fn backup_filter_preserves_personal_archives_and_directories_and_reports_save_path() {
    let f = Fixture::new();
    let imports = &f.root.imports;
    let dir = imports.join("DesktopGo 作品.zip");
    fs::create_dir_all(dir.join("旧版.zip/空白")).unwrap();
    fs::write(dir.join("旧版.zip/笔记.txt"), "personal").unwrap();
    fs::write(dir.join("课程.zip"), b"not a backup").unwrap();
    let personal = imports.join("DesktopGo 项目.ZIP");
    let mut zip = zip::ZipWriter::new(fs::File::create(&personal).unwrap());
    zip.start_file("manifest.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(br#"{"product":"DesktopGo","release":"1.0.9"}"#)
        .unwrap();
    zip.finish().unwrap();
    let output = f._dir.path().join("完整备份.zip");
    let saved = archive::create(&f.root, &output).unwrap();
    let response = serde_json::to_value(&saved).unwrap();
    assert_eq!(response["path"], json!(output));
    assert!(!response.to_string().contains("fake-only"));
    assert_eq!(response["summary"]["importedFiles"], 6);
    let (preview, _) = prepare(&f.root, &output).unwrap();
    let stage = preview.stage.path().join("Imported/0");
    assert_eq!(
        fs::read(stage.join("DesktopGo 项目.ZIP")).unwrap(),
        fs::read(personal).unwrap()
    );
    let restored = stage.join("DesktopGo 作品.zip");
    assert!(restored.join("旧版.zip/空白").is_dir());
    assert_eq!(
        fs::read(restored.join("旧版.zip/笔记.txt")).unwrap(),
        b"personal"
    );
    assert_eq!(
        fs::read(restored.join("课程.zip")).unwrap(),
        b"not a backup"
    );
    drop(preview);
    fs::copy(&output, imports.join("既有.zip")).unwrap();
    fs::copy(manual(&f, false), imports.join("历史数据.zip")).unwrap();
    let second = tempfile::tempdir().unwrap();
    inventory::capture(&f.root, second.path()).unwrap();
    let collected = second.path().join("Imported/0");
    assert!(!collected.join("既有.zip").exists());
    assert!(!collected.join("历史数据.zip").exists());
    assert!(collected.join("DesktopGo 项目.ZIP").is_file());
}

#[test]
fn a_managed_backup_or_output_inside_imports_cannot_report_full_success() {
    let f = Fixture::new();
    let inside = f.root.imports.join("out.zip");
    assert!(matches!(
        archive::create(&f.root, &inside),
        Err(Error::UnsafePath)
    ));
    assert!(!inside.exists());
    let backup = f.custom.join("previous.zip");
    fs::copy(manual(&f, false), &backup).unwrap();
    let mut snapshot = f.value(CATALOGS[0]);
    snapshot["icons"][1]["drag_out_source"] = json!(backup);
    f.put(CATALOGS[0], snapshot.to_string());
    let path = f._dir.path().join("old.zip");
    fs::write(&path, b"keep existing").unwrap();
    assert!(matches!(
        archive::create(&f.root, &path),
        Err(Error::ManagedBackup)
    ));
    assert_eq!(fs::read(path).unwrap(), b"keep existing");
}
