//! A standard ZIP with manifest.json and one entry per inventoried file or directory.
use super::{inventory, legacy, model::*, references, zip_reader};
use std::{
    fs::{self, File},
    io::{self, BufWriter, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

pub(super) fn is_zip(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
}

fn write(output: &File, stage: &Path, manifest: &Manifest) -> Result<()> {
    let data = serde_json::to_vec(manifest)?;
    if data.len() as u64 > MAX_JSON {
        return Err(Error::Limit);
    }
    let mut zip = ZipWriter::new(BufWriter::new(output));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file(zip_reader::MANIFEST, options)
        .map_err(io::Error::from)?;
    zip.write_all(&data)?;
    for item in &manifest.files {
        if let Some(hash) = &item.sha256 {
            // Allow for deflate overhead near the 32-bit ZIP size limit.
            zip.start_file(&item.path, options.large_file(item.size >= 4_000_000_000))
                .map_err(io::Error::from)?;
            let file = File::open(stage.join(&item.path))?;
            if &stream(file, &mut zip, item.size)? != hash {
                return Err(Error::Changed);
            }
        } else {
            zip.add_directory(item.path.as_str(), options)
                .map_err(io::Error::from)?;
        }
    }
    zip.finish().map_err(io::Error::from)?.flush()?;
    output.sync_all()?;
    Ok(())
}

// Name alone isn't enough: ordinary user ZIPs in Imported Files must be backed up.
pub(super) fn existing_backup(path: &Path) -> Result<bool> {
    if !is_zip(path) {
        return Ok(false);
    }
    let Ok((mut zip, data)) = zip_reader::open(File::open(path)?) else {
        return Ok(false);
    };
    if let Ok(m) = serde_json::from_slice::<Manifest>(&data) {
        return Ok(m.check(&m.profile).is_ok()
            && zip.len() == m.files.len() + 1
            && zip.index_for_name(DB).is_some()
            && zip.index_for_name(SETTINGS).is_some());
    }
    Ok(legacy::is_backup(&mut zip, &data))
}

// Only manifest paths are used for extraction, never arbitrary archive paths.
// With no staging directory this checks a just-written ZIP before publishing it.
fn verify(zip: &mut ZipArchive<File>, m: &Manifest, stage: Option<&Path>) -> Result<()> {
    if zip.len() != m.files.len() + 1 {
        return Err(Error::Corrupt);
    }
    for item in &m.files {
        let name = if item.sha256.is_none() {
            format!("{}/", item.path)
        } else {
            item.path.clone()
        };
        let mut entry = zip.by_name(&name).map_err(|_| Error::Missing)?;
        if entry.name_raw() != name.as_bytes()
            || entry.size() != item.size
            || entry.is_dir() != item.sha256.is_none()
        {
            return Err(Error::Corrupt);
        }
        let dest = stage.map(|root| root.join(&item.path));
        if let Some(path) = &dest {
            safe(path)?;
            if entry.is_dir() {
                fs::create_dir_all(path)?;
            } else {
                fs::create_dir_all(path.parent().ok_or(Error::UnsafePath)?)?;
            }
        }
        if let Some(expected) = &item.sha256 {
            let hash = match dest {
                Some(path) => stream(&mut entry, File::create_new(path)?, item.size)?,
                None => stream(&mut entry, io::sink(), item.size)?,
            };
            if &hash != expected {
                return Err(Error::Corrupt);
            }
        }
        if entry.read(&mut [0]).map_err(|_| Error::Corrupt)? != 0 {
            return Err(Error::Corrupt);
        }
    }
    Ok(())
}

pub(super) fn read(file: File, profile: &str, stage: Option<&Path>) -> Result<(Manifest, bool)> {
    let (mut zip, data) = zip_reader::open(file)?;
    let Ok(manifest) = serde_json::from_slice::<Manifest>(&data) else {
        let stage = stage.ok_or(Error::Invalid)?;
        return legacy::read(zip, &data, profile, stage).map(|m| (m, true));
    };
    let total = manifest.check(profile)?;
    if let Some(root) = stage {
        space(root, total)?;
    }
    verify(&mut zip, &manifest, stage)?;
    Ok((manifest, false))
}

pub(super) fn create(root: &Roots, output: &Path) -> Result<SavedBackup> {
    use crate::imported_files::relative_to;
    safe(output)?;
    let parent = output.parent().ok_or(Error::UnsafePath)?;
    let name = output
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(Error::UnsafePath)?;
    component(name)?;
    if !is_zip(output)
        || [&root.roaming, &root.imports, &root.local]
            .iter()
            .any(|dir| relative_to(output, dir).is_some())
            && parent != root.local.join("Backups")
    {
        return Err(Error::UnsafePath);
    }
    let stage = super::restore::temporary(root)?;
    let manifest = {
        #[cfg(windows)]
        let _guard = crate::icons::lock_icon_library_for_edit().map_err(|_| Error::Busy)?;
        inventory::capture(root, stage.path())?
    };
    if manifest
        .imports
        .iter()
        .any(|dir| relative_to(output, dir).is_some())
    {
        return Err(Error::UnsafePath);
    }
    let settings: serde_json::Value = json(&stage.path().join(SETTINGS))?;
    if settings["importedFilesDirectory"]
        .as_str()
        .filter(|dir| !dir.is_empty())
        .is_some_and(|dir| relative_to(output, Path::new(dir)).is_some())
    {
        return Err(Error::UnsafePath);
    }
    let summary = references::inspect(stage.path(), &manifest, false)?;
    space(parent, summary.bytes)?;
    let tmp = NamedTempFile::new_in(parent)?;
    write(tmp.as_file(), stage.path(), &manifest)?;
    read(File::open(tmp.path())?, &root.profile, None)?;
    tmp.persist(output).map_err(|_| Error::Io)?;
    Ok(SavedBackup {
        path: crate::imported_files::display_path(output),
        summary,
    })
}
