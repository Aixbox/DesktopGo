//! Only enumerate DesktopGo-owned trees. A custom import location is not a tree
//! we own: collect individual source entries, never shortcut targets or siblings.
use super::{archive, database, model::*, references};
use crate::{icons::IconSnapshot, imported_files::relative_to};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[cfg(all(test, windows))]
mod tests;

type Inventory = BTreeMap<String, (PathBuf, bool, u64, SystemTime)>;

fn collect(items: &mut Inventory, path: &Path, name: &str) -> Result<()> {
    safe(path)?;
    let meta = fs::symlink_metadata(path)?;
    let dir = meta.is_dir();
    if !dir && !meta.is_file() {
        return Err(Error::UnsafePath);
    }
    if !dir && name.starts_with("Imported/") && archive::existing_backup(path)? {
        return Ok(());
    }
    validate_name(name, dir)?;
    if items.len() >= MAX_ENTRIES {
        return Err(Error::Limit);
    }
    items.insert(
        name.into(),
        (
            path.into(),
            dir,
            if dir { 0 } else { meta.len() },
            meta.modified()?,
        ),
    );
    if dir {
        for child in fs::read_dir(path)? {
            let child = child?;
            let part = child
                .file_name()
                .into_string()
                .map_err(|_| Error::UnsafePath)?;
            let lower = part.to_lowercase();
            if name.starts_with("Local/icons") && lower.contains(".dgo-preview-") {
                continue;
            }
            collect(items, &child.path(), &format!("{name}/{part}"))?;
        }
    }
    Ok(())
}

fn moved_sources(root: &Roots) -> Result<HashMap<String, PathBuf>> {
    let path = root.profile_path("Local/operation-log.json")?;
    if !path.try_exists()? {
        return Ok(HashMap::new());
    }
    let log: Vec<Value> = json(&path)?;
    let mut moved = HashMap::new();
    for record in log {
        let entry = &record["entry"];
        let (Some(id), Some(source)) = (record["icon"].as_str(), entry["path"].as_str()) else {
            continue;
        };
        match entry["action"].as_str() {
            Some("moveIn") => {
                moved.insert(id.to_owned(), PathBuf::from(source));
            }
            Some("rename") if moved.contains_key(id) => {
                moved.insert(id.to_owned(), source.into());
            }
            Some("moveOut" | "delete") => {
                moved.remove(id);
            }
            _ => (),
        }
    }
    Ok(moved)
}

type Missing = BTreeMap<&'static str, BTreeSet<String>>;

// An omitted but existing file (e.g. a filtered backup) is not a broken
// reference. Only record confirmed absences, checked again in the second scan.
fn missing_managed(root: &Roots, items: &Inventory, value: &str) -> Result<bool> {
    let path = Path::new(value);
    if !path.is_absolute() {
        return Ok(false);
    }
    let Some(rel) = references::managed_name(path, &root.local, &root.imports) else {
        return Ok(false);
    };
    if items.contains_key(&rel) {
        return Ok(false);
    }
    validate_name(&rel, false)?;
    safe(path)?;
    Ok(!path.try_exists()?)
}

fn additional_imports(
    root: &Roots,
    items: &Inventory,
    missing: &mut Missing,
) -> Result<Vec<PathBuf>> {
    let settings: Value = json(&root.profile_path(SETTINGS)?)?;
    let configured = settings["importedFilesDirectory"]
        .as_str()
        .filter(|p| !p.trim().is_empty())
        .into_iter()
        .chain(
            settings[crate::imported_files::PREVIOUS_DIRECTORIES]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        )
        .map(Path::new)
        .filter(|p| p.is_absolute())
        .collect::<Vec<_>>();
    let moved = moved_sources(root)?;
    let mut paths = Vec::new();
    for catalog in CATALOGS {
        let path = root.profile_path(catalog)?;
        if !path.try_exists()? {
            continue;
        }
        let snapshot: IconSnapshot = json(&path)?;
        for icon in snapshot.icons {
            for value in [&icon.path, &icon.target_path, &icon.drag_out_source] {
                if missing_managed(root, items, value)? {
                    missing.entry(catalog).or_default().insert(value.clone());
                }
            }
            let id = format!("{:x}", Sha256::digest(icon.id.as_bytes()));
            let fallback = icon.drag_out_source.is_empty()
                && relative_to(
                    Path::new(&icon.path),
                    &root.local.join("icon-library-entries"),
                )
                .is_some();
            let source = if !icon.drag_out_source.is_empty() {
                &icon.drag_out_source
            } else if fallback {
                // Older snapshots predate drag_out_source. Only infer files,
                // never recursively walk a directory from a shortcut target.
                &icon.target_path
            } else {
                &icon.path
            };
            let path = Path::new(source);
            if !path.is_absolute()
                || relative_to(path, &root.imports).is_some()
                || relative_to(path, &root.local).is_some()
            {
                continue;
            }
            let custom = configured
                .iter()
                .any(|dir| relative_to(path, dir).is_some_and(|r| !r.as_os_str().is_empty()));
            let history = moved
                .get(&id)
                .is_some_and(|p| relative_to(path, p).is_some_and(|r| r.as_os_str().is_empty()));
            if history || custom {
                safe(path)?;
                if fallback && !history && path.is_dir() {
                    continue;
                }
                if path.try_exists()? {
                    paths.push(path.to_owned());
                } else {
                    missing.entry(catalog).or_default().insert(source.clone());
                }
            }
        }
    }
    Ok(distinct_roots(paths))
}

fn distinct_roots(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort();
    paths.dedup();
    let mut result: Vec<PathBuf> = Vec::new();
    for path in paths {
        if !result.last().is_some_and(|p| path.starts_with(p)) {
            result.push(path)
        }
    }
    result
}

fn scan(root: &Roots) -> Result<(Inventory, Vec<PathBuf>, Missing)> {
    safe(&root.roaming)?;
    let mut items = Inventory::new();
    for entry in fs::read_dir(&root.roaming)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".json") {
            collect(&mut items, &entry.path(), &format!("Roaming/{name}"))?;
        }
    }
    for rel in CATALOGS
        .into_iter()
        .chain(LOCAL_FILES)
        .chain(["Local/icons", "Local/icon-library-entries"])
    {
        let path = root.local.join(rel.trim_start_matches("Local/"));
        safe(&path)?;
        if path.try_exists()? {
            collect(&mut items, &path, rel)?;
        }
    }
    let mut imports = vec![root.imports.clone()];
    safe(&root.imports)?;
    if root.imports.try_exists()? {
        collect(&mut items, &root.imports, "Imported/0")?;
    }
    let mut missing = Missing::new();
    for path in additional_imports(root, &items, &mut missing)? {
        let parent = path.parent().ok_or(Error::UnsafePath)?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(Error::UnsafePath)?;
        let idx = imports.len();
        imports.push(parent.into());
        let rel = format!("Imported/{idx}/{name}");
        collect(&mut items, &path, &rel)?;
        // A directly managed custom item cannot silently become an external
        // reference just because the file itself is a previous backup.
        if !items.contains_key(&rel) {
            return Err(Error::ManagedBackup);
        }
    }
    Ok((items, imports, missing))
}

// Keep absence information inside the checksummed staging copy only. Never
// trust a marker left in a live profile or manufacture a filesystem object.
fn record_missing(stage: &Path, files: &mut [Item], missing: &Missing) -> Result<()> {
    for file in files
        .iter_mut()
        .filter(|f| CATALOGS.contains(&f.path.as_str()))
    {
        let path = stage.join(&file.path);
        let mut snapshot: Value = json(&path)?;
        if snapshot.get(references::MISSING).is_some() {
            return Err(Error::Invalid);
        }
        if let Some(paths) = missing.get(file.path.as_str()) {
            snapshot[references::MISSING] = serde_json::to_value(paths)?;
            let bytes = serde_json::to_vec(&snapshot)?;
            file.size = bytes.len() as u64;
            if file.size > MAX_JSON {
                return Err(Error::Limit);
            }
            fs::write(path, &bytes)?;
            file.sha256 = Some(format!("{:x}", Sha256::digest(bytes)));
        }
    }
    Ok(())
}

pub(super) fn capture(root: &Roots, stage: &Path) -> Result<Manifest> {
    let db = database::read(&root.profile_path(DB)?)?;
    let before = database::version(&db)?;
    let (items, imports, missing) = scan(root)?;
    let size = items.values().try_fold(0u64, |n, (_, _, size, _)| {
        n.checked_add(*size)
            .filter(|n| *n <= MAX_BYTES)
            .ok_or(Error::Limit)
    })?;
    space(stage, size)?;
    fs::create_dir(stage.join("Local"))?;
    let snapshot = stage.join(DB);
    database::snapshot(&db, &snapshot)?;
    let size = snapshot.metadata()?.len();
    let mut files = vec![Item {
        path: DB.into(),
        sha256: Some(digest(&snapshot, size)?),
        size,
    }];
    for (name, (path, dir, size, _)) in &items {
        let dest = stage.join(name);
        let sha256 = if *dir {
            fs::create_dir_all(dest)?;
            None
        } else {
            safe(path)?;
            fs::create_dir_all(dest.parent().ok_or(Error::UnsafePath)?)?;
            let mut file = fs::File::open(path)?;
            let hash = stream(&mut file, fs::File::create_new(dest)?, *size)?;
            if io::copy(&mut file, &mut io::sink())? != 0 {
                return Err(Error::Changed);
            }
            Some(hash)
        };
        files.push(Item {
            path: name.clone(),
            size: *size,
            sha256,
        });
    }
    record_missing(stage, &mut files, &missing)?;
    let (after, roots, absent) = scan(root)?;
    if before != database::version(&db)? || items != after || roots != imports || missing != absent
    {
        return Err(Error::Changed);
    }
    let manifest = Manifest {
        format: 1,
        product: "DesktopGo".into(),
        version: root.version.clone(),
        time: chrono::Utc::now().to_rfc3339(),
        profile: root.profile.clone(),
        local: root.local.clone(),
        imports,
        files,
    };
    manifest.check(&root.profile)?;
    Ok(manifest)
}
