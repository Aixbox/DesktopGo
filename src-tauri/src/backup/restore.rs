//! Only the next process applies a restore, before opening stores or WebViews.
//! The intent journal is durable before the first mutation. A restart with an
//! outstanding journal always rolls back, and rollback itself is repeatable.
use super::{model::*, references};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempDir};
use uuid::Uuid;

const PENDING: &str = ".desktopgo-restore";
const TEMP_PREFIX: &str = ".desktopgo-backup-";
const JOURNAL: &str = "journal.json";
const SIDECARS: [&str; 3] = [
    "Local/app_state.db-wal",
    "Local/app_state.db-shm",
    "Local/app_state.db-journal",
];
#[derive(Serialize, Deserialize)]
struct Ticket {
    id: Uuid,
    legacy: bool,
    manifest: Manifest,
}
#[derive(Serialize, Deserialize)]
struct Change {
    name: String,
    existed: bool,
}
#[derive(Serialize, Deserialize)]
struct Journal {
    id: Uuid,
    changes: Vec<Change>,
}
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Notice {
    pub success: bool,
    pub safety: String,
    pub error: Option<Error>,
}

pub(super) fn temporary(root: &Roots) -> Result<TempDir> {
    safe(&root.local)?;
    fs::create_dir_all(&root.local)?;
    Ok(tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .rand_bytes(24)
        .tempdir_in(&root.local)?)
}

// A forced process exit skips TempDir::drop. Only reclaim our own generated
// scratch directories after single-instance startup, never a selected path.
pub(super) fn clean_abandoned(root: &Roots) {
    if safe(&root.local).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(&root.local) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(tail) = name.to_str().and_then(|n| n.strip_prefix(TEMP_PREFIX)) else {
            continue;
        };
        if tail.len() == 24
            && tail.bytes().all(|b| b.is_ascii_alphanumeric())
            && safe(&entry.path()).is_ok()
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

pub(super) fn safety_path(root: &Roots, id: Uuid) -> PathBuf {
    root.local.join("Backups").join(format!(
        "DesktopGo-{}-before-restore-{id}.dgobak",
        root.version
    ))
}
fn import_dir(root: &Roots, id: Uuid) -> PathBuf {
    root.imports.join(format!("Restored-{id}"))
}
fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() as u64 > MAX_JSON {
        return Err(Error::Limit);
    }
    let mut file = NamedTempFile::new_in(path.parent().ok_or(Error::UnsafePath)?)?;
    file.write_all(&bytes)?;
    file.as_file().sync_all()?;
    file.persist_noclobber(path).map_err(|_| Error::Io)?;
    Ok(())
}

fn verify(root: &Roots, stage: &Path, t: &Ticket) -> Result<()> {
    t.manifest.check(&root.profile)?;
    for file in &t.manifest.files {
        let path = stage.join(&file.path);
        safe(&path)?;
        match &file.sha256 {
            Some(hash) if &digest(&path, file.size)? == hash => (),
            None if path.is_dir() => (),
            _ => return Err(Error::Corrupt),
        }
    }
    references::inspect(stage, &t.manifest, t.legacy)?;
    Ok(())
}

pub(super) fn schedule(
    root: &Roots,
    stage: TempDir,
    manifest: Manifest,
    legacy: bool,
    id: Uuid,
) -> Result<()> {
    let ticket = Ticket {
        id,
        legacy,
        manifest,
    };
    verify(root, stage.path(), &ticket)?;
    let pending = root.local.join(PENDING);
    safe(&pending)?;
    if pending.try_exists()? {
        return Err(Error::Busy);
    }
    save(&stage.path().join("ticket.json"), &ticket)?;
    fs::rename(stage.path(), pending)?;
    Ok(())
}

fn target(root: &Roots, name: &str) -> Result<PathBuf> {
    if SIDECARS.contains(&name) {
        let path = root.local.join(&name[6..]);
        safe(&path)?;
        return Ok(path);
    }
    root.profile_path(name)
}
fn old(root: &Roots, id: Uuid, name: &str) -> Result<PathBuf> {
    let path = target(root, name)?;
    let dir = if path.starts_with(&root.roaming) {
        &root.roaming
    } else {
        &root.local
    };
    let old = dir.join(format!(".restore-old-{id}")).join(name);
    safe(&old)?;
    Ok(old)
}
fn plan(root: &Roots, t: &Ticket) -> Result<Journal> {
    // Only remove omitted files with a known singleton role, e.g. an old
    // background of another format, a stale PIN or a sidecar from the old DB.
    let mut replace = std::collections::BTreeSet::new();
    for name in LOCAL_FILES.into_iter().chain(CATALOGS).chain(SIDECARS) {
        replace.insert(name.to_string());
    }
    for name in STORES {
        replace.insert(format!("Roaming/{name}"));
    }
    for f in &t.manifest.files {
        if f.sha256.is_some() && !f.path.starts_with("Imported/") {
            replace.insert(f.path.clone());
        }
    }
    let mut changes = Vec::new();
    for name in replace {
        let path = target(root, &name)?;
        let existed = path.try_exists()?;
        if (existed && !path.is_file()) || old(root, t.id, &name)?.try_exists()? {
            return Err(Error::UnsafePath);
        }
        changes.push(Change { name, existed });
    }
    Ok(Journal { id: t.id, changes })
}

fn copy(source: &Path, dest: &Path) -> Result<()> {
    safe(source)?;
    safe(dest)?;
    let parent = dest.parent().ok_or(Error::UnsafePath)?;
    fs::create_dir_all(parent)?;
    let mut temp = NamedTempFile::new_in(parent)?;
    std::io::copy(&mut File::open(source)?, &mut temp)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(dest).map_err(|_| Error::Io)?;
    Ok(())
}
fn save_originals(root: &Roots, journal: &Journal) -> Result<()> {
    for change in &journal.changes {
        if change.existed {
            let previous = old(root, journal.id, &change.name)?;
            fs::create_dir_all(previous.parent().ok_or(Error::UnsafePath)?)?;
            fs::rename(target(root, &change.name)?, previous)?;
        }
    }
    Ok(())
}
fn install(root: &Roots, stage: &Path, t: &Ticket) -> Result<()> {
    let imports = import_dir(root, t.id);
    for f in &t.manifest.files {
        let dest = references::destination(root, &imports, &f.path)?;
        if f.sha256.is_some() {
            copy(&stage.join(&f.path), &dest)?;
            #[cfg(windows)]
            if f.path.starts_with("Local/icons/") {
                crate::icons::remove_derivatives(&dest);
            }
        } else {
            fs::create_dir_all(dest)?;
        }
    }
    Ok(())
}

fn rollback(root: &Roots, journal: &Journal) -> Result<()> {
    for change in journal.changes.iter().rev() {
        let dest = target(root, &change.name)?;
        let previous = old(root, journal.id, &change.name)?;
        if change.existed && !previous.try_exists()? {
            continue;
        }
        if dest.try_exists()? {
            fs::remove_file(&dest)?;
        }
        if change.existed {
            fs::rename(previous, dest)?;
        }
    }
    let imports = import_dir(root, journal.id);
    safe(&imports)?;
    if imports.try_exists()? {
        fs::remove_dir_all(imports)?;
    }
    Ok(())
}

fn apply(root: &Roots, stage: &Path, t: &Ticket) -> Result<()> {
    verify(root, stage, t)?;
    let imports = import_dir(root, t.id);
    safe(&imports)?;
    if imports.try_exists()? {
        return Err(Error::UnsafePath);
    }
    let total = t.manifest.check(&root.profile)?;
    space(&root.local, total)?;
    references::relocate(stage, root, &imports, &t.manifest)?;
    let journal = plan(root, t)?;
    save(&stage.join(JOURNAL), &journal)?;
    save_originals(root, &journal)?;
    install(root, stage, t)
}

fn finish(root: &Roots, stage: &Path, id: Uuid) -> Result<()> {
    // A single rename is the commit point. Never replay after cleanup starts.
    let done = root.local.join(format!(".restore-complete-{id}"));
    fs::rename(stage, &done)?;
    for dir in [&root.local, &root.roaming] {
        let old = dir.join(format!(".restore-old-{id}"));
        if safe(&old).is_ok() {
            let _ = fs::remove_dir_all(old);
        }
    }
    let _ = fs::remove_dir_all(done);
    Ok(())
}

pub(super) fn startup(root: &Roots) -> Result<Option<Notice>> {
    let stage = root.local.join(PENDING);
    if !stage.try_exists()? {
        return Ok(None);
    }
    safe(&stage)?;
    let journal = stage.join(JOURNAL);
    let (id, error) = if journal.try_exists()? {
        let j: Journal = json(&journal)?;
        (j.id, Some(Error::Recovery))
    } else {
        let t: Ticket = json(&stage.join("ticket.json"))?;
        (t.id, apply(root, &stage, &t).err())
    };
    if error.is_some() && journal.try_exists()? {
        rollback(root, &json(&journal)?)?;
    }
    finish(root, &stage, id)?;
    Ok(Some(Notice {
        success: error.is_none(),
        safety: safety_path(root, id).to_string_lossy().into_owned(),
        error,
    }))
}

#[cfg(test)]
pub(super) fn simulate_interruption(root: &Roots) {
    let stage = root.local.join(PENDING);
    let ticket: Ticket = json(&stage.join("ticket.json")).unwrap();
    let journal = plan(root, &ticket).unwrap();
    save(&stage.join(JOURNAL), &journal).unwrap();
    save_originals(root, &journal).unwrap();
    copy(&stage.join(DB), &root.local.join("app_state.db")).unwrap();
    copy(&stage.join(SETTINGS), &root.roaming.join("settings.json")).unwrap();
}
