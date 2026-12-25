//! Relocate inventoried objects and explicitly absent icon references. Never
//! open source paths from a manifest or reserialize layout/AI JSON strings.
use super::{database, model::*};
use crate::{
    icons::IconSnapshot,
    imported_files::{display_path, relative_to},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

pub(super) const MISSING: &str = "_desktopgoMissingReferences";

pub(super) fn managed_name(path: &Path, local: &Path, imports: &Path) -> Option<String> {
    let (prefix, tail) = if let Some(tail) = relative_to(path, &local.join("icon-library-entries"))
    {
        ("Local/icon-library-entries", tail)
    } else {
        ("Imported/0", relative_to(path, imports)?)
    };
    if tail.as_os_str().is_empty() {
        return Some(prefix.into());
    }
    Some(format!(
        "{prefix}/{}",
        display_path(&tail).replace('\\', "/")
    ))
}

fn key(path: &Path) -> String {
    display_path(path).replace('\\', "/").to_lowercase()
}
struct Index<'a> {
    objects: HashMap<String, &'a str>,
    names: HashSet<String>,
    missing: HashMap<String, String>,
}
impl<'a> Index<'a> {
    fn new(m: &'a Manifest) -> Result<Self> {
        let mut objects = HashMap::new();
        let mut names = HashSet::new();
        for f in &m.files {
            let path = if let Some(i) = import_index(&f.path) {
                let tail = f.path.splitn(3, '/').nth(2).unwrap_or_default();
                if tail.is_empty() {
                    m.imports[i].clone()
                } else {
                    m.imports[i].join(tail)
                }
            } else if let Some(tail) = f.path.strip_prefix("Local/") {
                m.local.join(tail)
            } else {
                continue;
            };
            if objects.insert(key(&path), f.path.as_str()).is_some() {
                return Err(Error::UnsafePath);
            }
            names.insert(f.path.to_lowercase());
        }
        Ok(Self {
            objects,
            names,
            missing: HashMap::new(),
        })
    }
    // Read only the checked catalog. A foreign absolute path is a lookup key,
    // never a path to probe on this machine. Missing paths are not objects.
    fn read_missing(&mut self, snapshot: &mut Value, m: &Manifest) -> Result<()> {
        self.missing.clear();
        let Some(value) = snapshot
            .as_object_mut()
            .ok_or(Error::Invalid)?
            .remove(MISSING)
        else {
            return Ok(());
        };
        for source in serde_json::from_value::<Vec<String>>(value)? {
            let path = Path::new(&source);
            crate::imported_files::validate_local_path(path).map_err(|_| Error::UnsafePath)?;
            if self.lookup(&source).is_some() {
                return Err(Error::Invalid);
            }
            let rel = if let Some(rel) = managed_name(path, &m.local, &m.imports[0]) {
                rel
            } else {
                // A missing custom import has no inventory root. Keep its name
                // isolated from actual imported files and other custom roots.
                let name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or(Error::UnsafePath)?;
                format!("Imported/0/.missing/{:x}/{name}", Sha256::digest(key(path)))
            };
            validate_name(&rel, false)?;
            if self.names.contains(&rel.to_lowercase()) {
                return Err(Error::Invalid);
            }
            self.missing.insert(key(path), rel);
        }
        Ok(())
    }
    fn lookup(&self, source: &str) -> Option<&str> {
        self.objects.get(&key(Path::new(source))).copied()
    }
    fn check_icon(&self, icon: &str) -> Result<()> {
        if icon.is_empty() {
            return Ok(());
        }
        let name = format!("Local/{}", icon.replace('\\', "/"));
        if !name.starts_with("Local/icons/") {
            return Err(Error::UnsafePath);
        }
        validate_name(&name, false)?;
        self.names
            .contains(&name.to_lowercase())
            .then_some(())
            .ok_or(Error::Missing)
    }
    fn check_paths(&self, paths: [&str; 3], m: &Manifest) -> Result<bool> {
        let mut external = false;
        for source in paths {
            let path = Path::new(source);
            if !path.is_absolute()
                || self.lookup(source).is_some()
                || self.missing.contains_key(&key(path))
            {
                continue;
            }
            if managed_name(path, &m.local, &m.imports[0]).is_some() {
                return Err(Error::Missing);
            }
            external = true;
        }
        Ok(external)
    }
}

fn inspect_catalog(path: &Path, index: &mut Index, m: &Manifest) -> Result<(usize, usize)> {
    let mut snapshot: Value = json(path)?;
    index.read_missing(&mut snapshot, m)?;
    let catalog: IconSnapshot = serde_json::from_value(snapshot)?;
    if catalog.version > 2 {
        return Err(Error::Invalid);
    }
    let mut ids = HashSet::new();
    let mut external = 0;
    for item in &catalog.icons {
        if item.hidden && !index.names.contains("local/hidden-icons.phc") {
            return Err(Error::Missing);
        }
        component(&item.id)?;
        if !ids.insert(&item.id) {
            return Err(Error::Invalid);
        }
        index.check_icon(&item.icon)?;
        if let Some(paths) = &item.legacy_icons {
            for icon in [&paths.master, &paths.small, &paths.medium, &paths.large] {
                index.check_icon(icon)?;
            }
        }
        if index.check_paths([&item.path, &item.target_path, &item.drag_out_source], m)? {
            external += 1;
        }
    }
    Ok((catalog.icons.len(), external))
}

pub(super) fn inspect(stage: &Path, m: &Manifest, legacy: bool) -> Result<Summary> {
    let mut index = Index::new(m)?;
    let mut summary = Summary {
        version: m.version.clone(),
        time: m.time.clone(),
        legacy,
        icons: 0,
        files: 0,
        imported_files: 0,
        bytes: 0,
        history: database::validate(&stage.join(DB))?,
        external: 0,
    };
    let has_library = stage.join(CATALOGS[0]).is_file();
    for file in &m.files {
        if file.sha256.is_none() {
            continue;
        }
        summary.files += 1;
        summary.bytes += file.size;
        let name = file.path.as_str();
        let path = stage.join(name);
        if name.starts_with("Imported/") {
            summary.imported_files += 1;
        } else if CATALOGS.contains(&name) {
            let (icons, external) = inspect_catalog(&path, &mut index, m)?;
            if !has_library || name == CATALOGS[0] {
                summary.icons += icons;
                summary.external += external;
            }
        } else if name.starts_with("Roaming/") {
            if !json::<Value>(&path)?.is_object() {
                return Err(Error::Invalid);
            }
        } else if name == "Local/operation-log.json" {
            json::<Vec<Value>>(&path)?;
        } else if name == "Local/hidden-icons.phc" {
            if file.size > 1024 {
                return Err(Error::Invalid);
            }
            let phc = fs::read_to_string(path)?;
            let parsed = argon2::PasswordHash::new(&phc).map_err(|_| Error::Invalid)?;
            if parsed.algorithm.as_str() != "argon2id"
                || parsed.hash.is_none()
                || parsed.salt.is_none()
            {
                return Err(Error::Invalid);
            }
        }
    }
    Ok(summary)
}

pub(super) fn destination(root: &Roots, imports: &Path, rel: &str) -> Result<PathBuf> {
    if let Some(tail) = rel.strip_prefix("Imported/") {
        let path = imports.join(tail);
        safe(&path)?;
        Ok(path)
    } else if let Some(tail) = rel.strip_prefix("Local/") {
        // The manifest has already checked the directory/file discriminator.
        let path = root.local.join(tail);
        safe(&path)?;
        Ok(path)
    } else {
        root.profile_path(rel)
    }
}

fn rewrite_icon(
    item: &mut Value,
    stage: &Path,
    root: &Roots,
    imports: &Path,
    index: &Index,
) -> Result<()> {
    let link = item["path"]
        .as_str()
        .and_then(|p| index.lookup(p))
        .map(str::to_owned);
    let mut target_changed = false;
    for field in [
        "path",
        "target_path",
        "drag_out_source",
        "working_directory",
        "custom_icon_path",
    ] {
        let Some(source) = item[field].as_str() else {
            continue;
        };
        if let Some(rel) = index.lookup(source) {
            let new = display_path(&destination(root, imports, rel)?);
            if field == "target_path" && new != source && rel.starts_with("Imported/") {
                target_changed = true;
            }
            item[field] = Value::String(new);
        } else if let Some(rel) = index.missing.get(&key(Path::new(source))) {
            let mut dest = destination(root, imports, rel)?;
            // Local entries are merged into an existing directory, unlike the
            // fresh import root. Never bind an absent entry to a namesake.
            if dest.try_exists()? {
                let name = dest.file_name().ok_or(Error::UnsafePath)?.to_owned();
                dest = dest
                    .with_file_name(".missing")
                    .join(format!("{:x}", Sha256::digest(key(&dest))))
                    .join(name);
                safe(&dest)?;
                if dest.try_exists()? {
                    return Err(Error::Changed);
                }
            }
            item[field] = Value::String(display_path(&dest));
        }
    }
    // Managed .lnk wrappers contain the previous absolute path. Rebuild only
    // these wrappers, never load/resolve the archived shortcut in the shell.
    if let Some(rel) = link.filter(|rel| {
        target_changed
            && rel.starts_with("Local/icon-library-entries/")
            && rel.to_lowercase().ends_with(".lnk")
    }) {
        #[cfg(windows)]
        crate::icons::create_shortcut_windows(
            &stage.join(rel),
            item["target_path"].as_str().ok_or(Error::Invalid)?,
            item["launch_arguments"].as_str().unwrap_or_default(),
            item["working_directory"].as_str().unwrap_or_default(),
        )
        .map_err(|_| Error::Io)?;
    }
    Ok(())
}

pub(super) fn relocate(stage: &Path, root: &Roots, imports: &Path, m: &Manifest) -> Result<()> {
    let mut index = Index::new(m)?;
    for rel in CATALOGS {
        let path = stage.join(rel);
        if !path.try_exists()? {
            continue;
        }
        let mut snapshot: Value = json(&path)?;
        index.read_missing(&mut snapshot, m)?;
        for item in snapshot["icons"].as_array_mut().ok_or(Error::Invalid)? {
            rewrite_icon(item, stage, root, imports, &index)?;
        }
        fs::write(path, serde_json::to_vec(&snapshot)?)?;
    }
    let settings = stage.join(SETTINGS);
    let mut value: Value = json(&settings)?;
    // Do not adopt a foreign machine's writable location. Future imports go
    // to the local default; this restore's files have a unique child directory.
    if value.get("importedFilesDirectory").is_some() {
        value["importedFilesDirectory"] = Value::String(String::new());
    }
    if let Some(settings) = value.as_object_mut() {
        settings.remove(crate::imported_files::PREVIOUS_DIRECTORIES);
        if let Some(path) = settings.get_mut("createFileTargetDir") {
            relocate_folder(path, &index, root, imports)?;
        }
    }
    fs::write(settings, serde_json::to_vec(&value)?)?;
    relocate_search(&stage.join(DB), &index, root, imports)?;
    Ok(())
}

fn relocate_folder(field: &mut Value, index: &Index, root: &Roots, imports: &Path) -> Result<bool> {
    if let Some(rel) = field
        .as_str()
        .and_then(|p| index.lookup(p))
        .filter(|p| p.starts_with("Imported/"))
    {
        *field = Value::String(display_path(&destination(root, imports, rel)?));
        return Ok(true);
    }
    Ok(false)
}

fn relocate_search(path: &Path, index: &Index, root: &Roots, imports: &Path) -> Result<()> {
    use rusqlite::{Connection, OpenFlags, OptionalExtension};
    let db = database::read(path)?;
    let raw: Option<String> = db
        .query_row(
            "SELECT value FROM kv_store WHERE key='search.bestMatchFolders'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    drop(db);
    let Some(raw) = raw else { return Ok(()) };
    let mut config: Value = serde_json::from_str(&raw)?;
    let mut changed = false;
    if let Some(folders) = config.get_mut("folders").and_then(Value::as_array_mut) {
        for folder in folders {
            if let Some(path) = folder.get_mut("path") {
                changed |= relocate_folder(path, index, root, imports)?;
            }
        }
    }
    if changed {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE;")?;
        db.execute(
            "UPDATE kv_store SET value=?1 WHERE key='search.bestMatchFolders'",
            [serde_json::to_string(&config)?],
        )?;
    }
    Ok(())
}
