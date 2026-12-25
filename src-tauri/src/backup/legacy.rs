//! Read-only importer for the 1.0.9 manual export. No generic ZIP extraction.
use super::{database, model::*};
use serde::{
    de::{self, MapAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::Value;
use std::{
    collections::HashMap,
    fmt,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};
use zip::ZipArchive;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manual {
    product: String,
    release: String,
    time: String,
    sources: Sources,
    icons: u64,
    folders: u64,
    dock: u64,
    in_folders: u64,
    grid: Value,
    layout_history: u64,
    layout_version: u8,
    revision: u64,
    layout_key: String,
    imported_files: u64,
    #[serde(deserialize_with = "unique_files")]
    files: HashMap<String, String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Sources {
    #[serde(alias = "roaming")]
    roaming: PathBuf,
    #[serde(alias = "local")]
    local: PathBuf,
    #[serde(alias = "install")]
    install: PathBuf,
}
fn unique_files<'de, D: Deserializer<'de>>(
    de: D,
) -> std::result::Result<HashMap<String, String>, D::Error> {
    struct Files;
    impl<'de> Visitor<'de> for Files {
        type Value = HashMap<String, String>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("unique files")
        }
        fn visit_map<M: MapAccess<'de>>(
            self,
            mut map: M,
        ) -> std::result::Result<Self::Value, M::Error> {
            let mut files = HashMap::new();
            while let Some((name, hash)) = map.next_entry::<String, String>()? {
                if files.insert(name.replace('\\', "/"), hash).is_some()
                    || files.len() > MAX_ENTRIES
                {
                    return Err(de::Error::custom("invalid files"));
                }
            }
            Ok(files)
        }
    }
    de.deserialize_map(Files)
}

fn mapped(name: &str, dir: bool) -> Result<Option<String>> {
    if dir && matches!(name, "Roaming" | "Local" | "Install") {
        return Ok(None);
    }
    if name == "Install/Imported Files" && dir {
        return Ok(Some("Imported/0".into()));
    }
    if let Some(tail) = name.strip_prefix("Install/Imported Files/") {
        return Ok(Some(format!("Imported/0/{tail}")));
    }
    if name.starts_with("Roaming/")
        || name == DB
        || name == CATALOGS[0]
        || name == "Local/background-original.png"
        || ["Local/icons", "Local/icon-library-entries"]
            .iter()
            .any(|r| name == *r || name.starts_with(&format!("{r}/")))
    {
        return Ok(Some(name.into()));
    }
    Err(Error::UnsafePath)
}

fn manifest(data: &[u8]) -> Result<Manual> {
    let mut m: Manual =
        serde_json::from_slice(data.strip_prefix(&[239, 187, 191]).unwrap_or(data))?;
    if m.product != "DesktopGo"
        || m.release != "1.0.9"
        || m.layout_version != 10
        || m.grid.is_null()
        || m.layout_key.is_empty()
        || [m.icons, m.folders, m.in_folders, m.dock, m.imported_files]
            .iter()
            .any(|n| *n > MAX_ENTRIES as u64)
    {
        return Err(Error::Invalid);
    }
    crate::imported_files::validate_local_path(&m.sources.roaming)
        .map_err(|_| Error::UnsafePath)?;
    if chrono::DateTime::parse_from_rfc3339(&m.time).is_err() {
        m.time = chrono::NaiveDateTime::parse_from_str(&m.time, "%Y-%m-%dT%H:%M:%S%.f")
            .map_err(|_| Error::Invalid)?
            .and_utc()
            .to_rfc3339();
    }
    Ok(m)
}

// A DesktopGo project archive may itself have a manifest.json. Only recognize
// a manual export by its typed manifest plus the required business entries.
pub(super) fn is_backup(archive: &mut ZipArchive<File>, data: &[u8]) -> bool {
    let Ok(manual) = manifest(data) else {
        return false;
    };
    [SETTINGS, DB, CATALOGS[0]].iter().all(|name| {
        manual.files.get(*name).is_some_and(|hash| valid_hash(hash))
            && archive.by_name(name).is_ok_and(|entry| entry.is_file())
    })
}

fn unpack(archive: &mut ZipArchive<File>, stage: &Path, m: &mut Manual) -> Result<Vec<Item>> {
    let mut files = Vec::new();
    let mut names = Names::default();
    let mut total = 0u64;
    let mut seen = std::collections::HashSet::new();
    let available = fs2::available_space(stage)?.saturating_sub(16 << 20);
    for i in 0..archive.len() {
        let mut f = archive.by_index(i).map_err(|_| Error::Corrupt)?;
        let raw = std::str::from_utf8(f.name_raw())
            .map_err(|_| Error::Invalid)?
            .replace('\\', "/");
        let name = raw.strip_suffix('/').unwrap_or(&raw);
        if !seen.insert(name.to_lowercase()) {
            return Err(Error::UnsafePath);
        }
        if name == "manifest.json" {
            continue;
        }
        let dir = f.is_dir();
        if dir && f.size() != 0 {
            return Err(Error::Invalid);
        }
        let Some(path) = mapped(name, dir)? else {
            continue;
        };
        names.add(&path, dir)?;
        let dest = stage.join(&path);
        safe(&dest)?;
        let size = f.size();
        total = total
            .checked_add(size)
            .filter(|n| *n <= MAX_BYTES)
            .ok_or(Error::Limit)?;
        if total > available {
            return Err(Error::Space);
        }
        let sha256 = if dir {
            fs::create_dir_all(dest)?;
            None
        } else {
            let expected = m
                .files
                .remove(name)
                .filter(|h| valid_hash(h))
                .ok_or(Error::Corrupt)?;
            fs::create_dir_all(dest.parent().ok_or(Error::UnsafePath)?)?;
            let hash = stream(&mut f, File::create_new(dest)?, size)?;
            if hash != expected || f.read(&mut [0])? != 0 {
                return Err(Error::Corrupt);
            }
            Some(hash)
        };
        files.push(Item { path, size, sha256 });
    }
    if !m.files.is_empty() {
        return Err(Error::Missing);
    }
    Ok(files)
}

pub(super) fn read(
    mut archive: ZipArchive<File>,
    data: &[u8],
    profile: &str,
    stage: &Path,
) -> Result<Manifest> {
    if profile != RELEASE {
        return Err(Error::Profile);
    }
    let mut m = manifest(data)?;
    let files = unpack(&mut archive, stage, &mut m)?;
    let manifest = Manifest {
        format: 1,
        profile: profile.into(),
        product: m.product,
        version: m.release,
        time: m.time,
        imports: vec![m.sources.install.join("Imported Files")],
        local: m.sources.local,
        files,
    };
    manifest.check(profile)?;
    let info = super::references::inspect(stage, &manifest, true)?;
    if !stage.join(CATALOGS[0]).is_file()
        || info.icons as u64 != m.icons
        || info.imported_files as u64 != m.imported_files
        || info.history != m.layout_history
    {
        return Err(Error::Missing);
    }
    let db = database::read(&stage.join(DB))?;
    let (version,revision):(u8,u64)=db.query_row("SELECT json_extract(value,'$.version'), json_extract(value,'$.revision') FROM kv_store WHERE key=?1 AND json_type(value,'$.items')='array' AND json_type(value,'$.slots')='array'",[m.layout_key],|row|Ok((row.get(0)?,row.get(1)?)))?;
    if version != 10 || revision != m.revision {
        return Err(Error::Database);
    }
    Ok(manifest)
}
