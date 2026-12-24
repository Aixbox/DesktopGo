//! On-disk namespace shared by both readers, inventory and the recovery journal.
use crate::imported_files::{reject_reparse_path, validate_local_path};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub(super) const DB: &str = "Local/app_state.db";
pub(super) const SETTINGS: &str = "Roaming/settings.json";
pub(super) const CATALOGS: [&str; 3] = [
    "Local/icon_library_snapshot.json",
    "Local/icons_snapshot.json",
    "Local/customapp_icons_snapshot.json",
];
pub(super) const STORES: [&str; 5] = [
    "settings.json",
    "aiConfig.json",
    "originalAppearance.json",
    "customNames.json",
    "search-shortcut-usage.json",
];
pub(super) const LOCAL_FILES: [&str; 5] = [
    "Local/background-original.jpg",
    "Local/background-original.webp",
    "Local/background-original.png",
    "Local/hidden-icons.phc",
    "Local/operation-log.json",
];
pub(super) const MAX_JSON: u64 = 64 << 20;
pub(super) const MAX_BYTES: u64 = 256 << 30;
pub(super) const MAX_ENTRIES: usize = 200_000;
pub(super) const RELEASE: &str = "com.aixbox.desktopgo";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Busy,
    Invalid,
    UnsafePath,
    Profile,
    Password,
    Corrupt,
    Database,
    Missing,
    ManagedBackup,
    Changed,
    Space,
    Io,
    Limit,
    Flush,
    Recovery,
}
pub(super) type Result<T> = std::result::Result<T, Error>;
impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::StorageFull => Self::Space,
            io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof => Self::Corrupt,
            io::ErrorKind::NotFound => Self::Missing,
            _ => Self::Io,
        }
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Database
    }
}

#[derive(Clone)]
pub(super) struct Roots {
    pub profile: String,
    pub version: String,
    pub local: PathBuf,
    pub roaming: PathBuf,
    pub imports: PathBuf,
}
impl Roots {
    pub fn profile_path(&self, rel: &str) -> Result<PathBuf> {
        validate_name(rel, false)?;
        let (dir, name) = rel.split_once('/').ok_or(Error::UnsafePath)?;
        let root = match dir {
            "Local" => &self.local,
            "Roaming" => &self.roaming,
            _ => return Err(Error::UnsafePath),
        };
        let path = root.join(name);
        safe(&path)?;
        Ok(path)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Manifest {
    pub format: u8,
    pub product: String,
    pub profile: String,
    pub version: String,
    pub time: String,
    pub local: PathBuf,
    pub imports: Vec<PathBuf>,
    pub files: Vec<Item>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Item {
    pub path: String,
    pub size: u64,
    // None denotes a directory. Even an empty regular file has a digest.
    pub sha256: Option<String>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pub version: String,
    pub time: String,
    pub legacy: bool,
    pub icons: usize,
    pub files: usize,
    pub imported_files: usize,
    pub bytes: u64,
    pub history: u64,
    pub external: usize,
}

#[derive(Serialize)]
pub(crate) struct SavedBackup {
    pub path: String,
    pub summary: Summary,
}

pub(super) fn safe(path: &Path) -> Result<()> {
    validate_local_path(path).map_err(|_| Error::UnsafePath)?;
    reject_reparse_path(path).map_err(|_| Error::UnsafePath)
}

pub(super) fn component(name: &str) -> Result<()> {
    crate::windows_file_name::validate_file_name(name).map_err(|_| Error::UnsafePath)?;
    // Do not let a short (8.3) alias select a different existing destination.
    let stem = name.split('.').next().unwrap_or_default();
    if stem.len() <= 8
        && stem
            .rsplit_once('~')
            .is_some_and(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(Error::UnsafePath);
    }
    Ok(())
}

pub(super) fn validate_name(path: &str, directory: bool) -> Result<()> {
    if path.len() > 4096 || path.split('/').count() > 100 {
        return Err(Error::Limit);
    }
    for part in path.split('/') {
        component(part)?;
    }
    let allowed = if let Some(name) = path.strip_prefix("Roaming/") {
        !directory
            && !name.contains('/')
            && name.ends_with(".json")
            && !STORES
                .iter()
                .any(|s| s.eq_ignore_ascii_case(name) && *s != name)
    } else if path == DB || CATALOGS.contains(&path) || LOCAL_FILES.contains(&path) {
        !directory
    } else if let Some(rest) = path.strip_prefix("Imported/") {
        let (index, tail) = rest.split_once('/').unwrap_or((rest, ""));
        index.parse::<usize>().is_ok_and(|i| i.to_string() == index)
            && (directory || !tail.is_empty())
    } else {
        ["Local/icons", "Local/icon-library-entries"]
            .iter()
            .any(|root| {
                (directory && path == *root)
                    || path
                        .strip_prefix(root)
                        .is_some_and(|tail| tail.starts_with('/'))
            })
    };
    allowed.then_some(()).ok_or(Error::UnsafePath)
}

#[derive(Default)]
pub(super) struct Names(HashMap<String, (String, bool, bool)>);
impl Names {
    pub fn add(&mut self, name: &str, dir: bool) -> Result<()> {
        validate_name(name, dir)?;
        let mut part = name;
        loop {
            let leaf = part == name;
            let entry = self
                .0
                .entry(part.to_lowercase())
                .or_insert_with(|| (part.into(), !leaf || dir, false));
            if entry.0 != part || entry.1 != (!leaf || dir) || (leaf && entry.2) {
                return Err(Error::UnsafePath);
            }
            entry.2 |= leaf;
            let Some((parent, _)) = part.rsplit_once('/') else {
                break;
            };
            part = parent;
        }
        if self.0.len() > MAX_ENTRIES {
            return Err(Error::Limit);
        }
        Ok(())
    }
}

impl Manifest {
    pub fn check(&self, profile: &str) -> Result<u64> {
        if self.format != 1
            || self.product != "DesktopGo"
            || self.version.parse::<semver::Version>().is_err()
            || chrono::DateTime::parse_from_rfc3339(&self.time).is_err()
        {
            return Err(Error::Invalid);
        }
        if self.profile != profile {
            return Err(Error::Profile);
        }
        if self.files.len() > MAX_ENTRIES
            || self.imports.is_empty()
            || self.imports.len() > MAX_ENTRIES
        {
            return Err(Error::Limit);
        }
        for path in self.imports.iter().chain([&self.local]) {
            validate_local_path(path).map_err(|_| Error::UnsafePath)?;
            if path.parent().is_none() {
                return Err(Error::UnsafePath);
            }
        }
        let mut names = Names::default();
        let mut total = 0u64;
        for f in &self.files {
            names.add(&f.path, f.sha256.is_none())?;
            if let Some(i) = import_index(&f.path) {
                if i >= self.imports.len() {
                    return Err(Error::Invalid);
                }
            }
            match &f.sha256 {
                Some(hash) if valid_hash(hash) => (),
                None if f.size == 0 => (),
                _ => return Err(Error::Invalid),
            }
            total = total
                .checked_add(f.size)
                .filter(|n| *n <= MAX_BYTES)
                .ok_or(Error::Limit)?;
        }
        if ![SETTINGS, DB]
            .iter()
            .all(|p| self.files.iter().any(|f| f.path == *p))
        {
            return Err(Error::Missing);
        }
        Ok(total)
    }
}
pub(super) fn import_index(rel: &str) -> Option<usize> {
    rel.strip_prefix("Imported/")?
        .split('/')
        .next()?
        .parse()
        .ok()
}
pub(super) fn valid_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(super) fn space(path: &Path, size: u64) -> Result<()> {
    if fs2::available_space(path)? < size.saturating_add(16 << 20) {
        return Err(Error::Space);
    }
    Ok(())
}
pub(super) fn json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    safe(path)?;
    if fs::metadata(path)?.len() > MAX_JSON {
        return Err(Error::Limit);
    }
    let data = fs::read(path)?;
    Ok(serde_json::from_slice(
        data.strip_prefix(&[239, 187, 191]).unwrap_or(&data),
    )?)
}
pub(super) fn stream(input: impl Read, mut out: impl Write, size: u64) -> Result<String> {
    let mut reader = input.take(size);
    let mut hash = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    while reader.limit() != 0 {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            return Err(Error::Corrupt);
        }
        hash.update(&buf[..n]);
        out.write_all(&buf[..n])?;
    }
    Ok(format!("{:x}", hash.finalize()))
}
pub(super) fn digest(path: &Path, size: u64) -> Result<String> {
    safe(path)?;
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() != size {
        return Err(Error::Changed);
    }
    stream(&mut file, io::sink(), size)
}
