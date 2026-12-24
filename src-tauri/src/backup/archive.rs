//! v1 is a standard passphrase-encrypted age stream. Its plaintext is a bounded
//! JSON manifest (u64 LE length), followed by exact file bytes in manifest order.
//! Reading to EOF authenticates the final chunk, including for an empty last file.
use super::{inventory, model::*, references};
use age::{scrypt, secrecy::SecretString, Decryptor, Encryptor};
use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

pub(super) fn password(value: String) -> Result<SecretString> {
    if value.trim().chars().count() < 10 || value.len() > 1024 {
        return Err(Error::Password);
    }
    Ok(value.into())
}
fn write(output: &File, stage: &Path, manifest: &Manifest, pass: &SecretString) -> Result<()> {
    let data = serde_json::to_vec(manifest)?;
    if data.len() as u64 > MAX_JSON {
        return Err(Error::Limit);
    }
    let mut recipient = scrypt::Recipient::new(pass.clone());
    recipient.set_work_factor(17);
    let encrypt = Encryptor::with_recipients([&recipient as &dyn age::Recipient].into_iter())
        .map_err(|_| Error::Io)?;
    let mut out = encrypt.wrap_output(BufWriter::new(output))?;
    out.write_all(&(data.len() as u64).to_le_bytes())?;
    out.write_all(&data)?;
    for item in &manifest.files {
        if let Some(hash) = &item.sha256 {
            let file = File::open(stage.join(&item.path))?;
            if &stream(file, &mut out, item.size)? != hash {
                return Err(Error::Changed);
            }
        }
    }
    out.finish()?.flush()?;
    output.sync_all()?;
    Ok(())
}

fn encrypted_stream(mut file: File) -> Result<Decryptor<impl Read>> {
    // Bound age's header parser to our single scrypt stanza before key derivation.
    let mut prefix = [0; 512];
    file.read_exact(&mut prefix)?;
    if !prefix.starts_with(b"age-encryption.org/v1\n-> scrypt ")
        || !prefix.windows(5).any(|s| s == b"\n--- ")
    {
        return Err(Error::Invalid);
    }
    let input = BufReader::new(io::Cursor::new(prefix).chain(file));
    Decryptor::new_buffered(input).map_err(|_| Error::Invalid)
}

// A regular file with a backup-looking name is still user data. Inspect only
// supported formats and never ask for, or attempt to guess, another password.
pub(super) fn existing_backup(path: &Path) -> Result<bool> {
    match path.extension().and_then(|s| s.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("dgobak") => {
            Ok(encrypted_stream(File::open(path)?).is_ok_and(|stream| stream.is_scrypt()))
        }
        Some(ext) if ext.eq_ignore_ascii_case("zip") => {
            Ok(super::legacy::is_backup(File::open(path)?))
        }
        _ => Ok(false),
    }
}

fn decrypt(file: File, pass: &SecretString) -> Result<impl Read> {
    let decryptor = encrypted_stream(file)?;
    let mut identity = scrypt::Identity::new(pass.clone());
    identity.set_max_work_factor(17);
    decryptor
        .decrypt([&identity as &dyn age::Identity].into_iter())
        .map_err(|_| Error::Password)
}

pub(super) fn read(
    file: File,
    profile: &str,
    pass: &SecretString,
    stage: Option<&Path>,
) -> Result<Manifest> {
    let mut input = decrypt(file, pass)?;
    let mut len = [0; 8];
    input.read_exact(&mut len)?;
    let len = u64::from_le_bytes(len);
    if len > MAX_JSON {
        return Err(Error::Limit);
    }
    let mut data = vec![0; len as usize];
    input.read_exact(&mut data)?;
    let manifest: Manifest = serde_json::from_slice(&data)?;
    let total = manifest.check(profile)?;
    if let Some(root) = stage {
        space(root, total)?;
    }
    for item in &manifest.files {
        let path = stage.map(|root| root.join(&item.path));
        if let Some(path) = &path {
            safe(path)?;
            if item.sha256.is_none() {
                fs::create_dir_all(path)?;
                continue;
            }
            fs::create_dir_all(path.parent().ok_or(Error::UnsafePath)?)?;
        }
        if let Some(hash) = &item.sha256 {
            let actual = match path {
                Some(dest) => stream(&mut input, File::create_new(dest)?, item.size)?,
                None => stream(&mut input, io::sink(), item.size)?,
            };
            if &actual != hash {
                return Err(Error::Corrupt);
            }
        }
    }
    if input.read(&mut [0])? != 0 {
        return Err(Error::Corrupt);
    }
    Ok(manifest)
}

pub(super) fn create(root: &Roots, output: &Path, pass: &SecretString) -> Result<SavedBackup> {
    use crate::imported_files::relative_to;
    safe(output)?;
    let parent = output.parent().ok_or(Error::UnsafePath)?;
    let name = output
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(Error::UnsafePath)?;
    component(name)?;
    if !name.to_lowercase().ends_with(".dgobak")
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
    write(tmp.as_file(), stage.path(), &manifest, pass)?;
    read(File::open(tmp.path())?, &root.profile, pass, None)?;
    tmp.persist(output).map_err(|_| Error::Io)?;
    Ok(SavedBackup {
        path: crate::imported_files::display_path(output),
        summary,
    })
}
