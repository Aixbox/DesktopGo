use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri_plugin_store::StoreExt;
use uuid::Uuid;

const IMPORTED_FILES_DIRECTORY_KEY: &str = "importedFilesDirectory";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveReview {
    pub source_path: String,
    pub target_path: String,
    pub requires_confirmation: bool,
    pub reason: String,
    pub allowed: bool,
}

pub(crate) fn default_directory() -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("Cannot resolve the installation directory: {error}"))?;
    let install_directory = executable
        .parent()
        .ok_or_else(|| "Cannot resolve the installation directory".to_string())?;
    Ok(install_directory.join("Imported Files"))
}

pub(crate) fn configured_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let saved = app
        .store(crate::storage_profile::settings_store_path())
        .ok()
        .and_then(|store| store.get(IMPORTED_FILES_DIRECTORY_KEY))
        .and_then(|value| value.as_str().map(str::to_owned))
        .filter(|path| !path.trim().is_empty());
    match saved {
        Some(path) => Ok(PathBuf::from(path)),
        None => default_directory(),
    }
}

pub(crate) fn set_directory(app: &tauri::AppHandle, value: &str) -> Result<String, String> {
    let value = value.trim();
    let (directory, stored) = if value.is_empty() {
        (default_directory()?, String::new())
    } else {
        let directory = writable_directory(app, Path::new(value))?;
        let stored = display_path(&directory);
        (directory, stored)
    };
    let store = app
        .store(crate::storage_profile::settings_store_path())
        .map_err(|error| format!("Cannot open settings store: {error}"))?;
    let previous = store.get(IMPORTED_FILES_DIRECTORY_KEY);
    store.set(
        IMPORTED_FILES_DIRECTORY_KEY,
        serde_json::Value::String(stored),
    );
    if let Err(error) = store.save() {
        match previous {
            Some(previous) => store.set(IMPORTED_FILES_DIRECTORY_KEY, previous),
            None => {
                store.delete(IMPORTED_FILES_DIRECTORY_KEY);
            }
        }
        return Err(format!("Cannot save import directory: {error}"));
    }
    Ok(display_path(&directory))
}

fn writable_directory(app: &tauri::AppHandle, path: &Path) -> Result<PathBuf, String> {
    use tauri::Manager;

    validate_local_path(path)?;
    reject_reparse_path(path)?;
    let remove_on_uninstall = [app.path().app_data_dir(), app.path().app_local_data_dir()];
    let check_uninstall = |path: &Path| -> Result<(), String> {
        for directory in remove_on_uninstall.iter().flatten() {
            let directory = fs::canonicalize(directory).unwrap_or_else(|_| directory.clone());
            if path_starts_with(path, &directory) {
                return Err("Choose a directory outside DesktopGo application data. The uninstaller can remove that folder and its contents.".to_string());
            }
        }
        Ok(())
    };
    check_uninstall(path)?;
    let cannot_write = |error| {
        format!(
        "Cannot write to import directory {}: {error}. Choose a writable directory in Settings.",
        display_path(path),
    )
    };
    fs::create_dir_all(path).map_err(cannot_write)?;
    reject_reparse_path(path)?;
    let directory = fs::canonicalize(path).map_err(cannot_write)?;
    check_uninstall(&directory)?;
    let probe_path = directory.join(format!(".desktopgo-write-test-{}", Uuid::new_v4()));
    drop(
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe_path)
            .map_err(cannot_write)?,
    );
    fs::remove_file(probe_path).map_err(cannot_write)?;
    Ok(directory)
}

pub(crate) fn default_directory_string() -> Result<String, String> {
    Ok(display_path(&default_directory()?))
}

pub(crate) fn review_source(app: &tauri::AppHandle, source: &str) -> Result<MoveReview, String> {
    let trimmed = source.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("shell:")
        || lower.starts_with("::{")
    {
        return Ok(MoveReview {
            source_path: trimmed.to_string(),
            target_path: String::new(),
            requires_confirmation: false,
            reason: String::new(),
            allowed: false,
        });
    }
    let source_path = Path::new(trimmed);
    validate_local_path(source_path)?;
    reject_reparse_path(source_path)?;
    let source_path = fs::canonicalize(source_path)
        .map_err(|error| format!("Cannot resolve source path {}: {error}", trimmed))?;
    let configured = configured_directory(app)?;
    check_path_relationship(&source_path, &configured)?;
    let destination_dir = writable_directory(app, &configured)?;
    check_path_relationship(&source_path, &destination_dir)?;
    let name = source_path
        .file_name()
        .ok_or("The source path has no file name")?;
    let destination = unique_destination(&destination_dir, name)?;
    let extension = source_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let (requires_confirmation, reason) = move_risk(source_path.is_dir(), &extension);
    Ok(MoveReview {
        source_path: display_path(&source_path),
        target_path: display_path(&destination),
        requires_confirmation,
        reason: reason.to_string(),
        allowed: true,
    })
}

pub(crate) fn move_source(
    app: &tauri::AppHandle,
    source: &Path,
    expected_destination: &Path,
    confirmed: bool,
) -> Result<PathBuf, String> {
    let move_enabled = app
        .store(crate::storage_profile::settings_store_path())
        .ok()
        .and_then(|store| store.get("moveDroppedFiles"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    if !move_enabled {
        return Err("Moving dropped files is disabled in Settings".to_string());
    }
    let review = review_source(app, &source.to_string_lossy())?;
    if !review.allowed || (review.requires_confirmation && !confirmed) {
        return Err("This item cannot move without explicit move confirmation".to_string());
    }
    let source = PathBuf::from(review.source_path);
    let destination = PathBuf::from(review.target_path);
    if destination != expected_destination {
        return Err(format!(
            "The import destination changed to {}. Review the new destination and retry.",
            display_path(&destination)
        ));
    }
    reject_reparse_tree(&source)?;
    move_without_replacing(&source, &destination)?;
    Ok(destination)
}

fn validate_local_path(path: &Path) -> Result<(), String> {
    use std::path::Component;
    let has_parent_or_stream = path.components().any(|component| match component {
        Component::ParentDir => true,
        Component::Normal(name) => name.to_string_lossy().contains(':'),
        _ => false,
    });
    #[cfg(windows)]
    let local = matches!(
        path.components().next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))
    );
    #[cfg(not(windows))]
    let local = true;
    if !local || !path.is_absolute() || has_parent_or_stream {
        return Err(format!(
            "An absolute local file path is required: {}",
            display_path(path)
        ));
    }
    Ok(())
}

fn check_path_relationship(source: &Path, destination: &Path) -> Result<(), String> {
    if path_starts_with(destination, source) {
        return Err(
            "The import directory cannot be the source item or one of its descendants".to_string(),
        );
    }
    if path_starts_with(source, destination) {
        return Err("The source item is already inside the import directory".to_string());
    }
    Ok(())
}

pub(crate) fn display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    #[cfg(windows)]
    let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
    path.to_string()
}

pub(crate) fn relative_to(path: &Path, base: &Path) -> Option<PathBuf> {
    let path = PathBuf::from(display_path(path));
    let base = PathBuf::from(display_path(base));
    let mut components = path.components();
    for parent in base.components() {
        let next = components.next()?;
        #[cfg(windows)]
        let equal = next.as_os_str().to_string_lossy().to_lowercase()
            == parent.as_os_str().to_string_lossy().to_lowercase();
        #[cfg(not(windows))]
        let equal = next == parent;
        if !equal {
            return None;
        }
    }
    Some(components.as_path().to_owned())
}

fn path_starts_with(path: &Path, base: &Path) -> bool {
    relative_to(path, base).is_some()
}

fn unique_destination(directory: &Path, name: &std::ffi::OsStr) -> Result<PathBuf, String> {
    let stem = Path::new(name)
        .file_stem()
        .unwrap_or(name)
        .to_string_lossy();
    let extension = Path::new(name).extension().map(|ext| ext.to_string_lossy());
    for index in 1..u32::MAX {
        let candidate = if index == 1 {
            directory.join(name)
        } else if let Some(extension) = &extension {
            directory.join(format!("{stem} ({index}).{extension}"))
        } else {
            directory.join(format!("{stem} ({index})"))
        };
        match fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(candidate),
            Err(error) => {
                return Err(format!(
                    "Cannot check import destination {}: {error}",
                    display_path(&candidate)
                ))
            }
        }
    }
    Err("Could not reserve a unique import file name".to_string())
}

const APPROVED_STANDALONE_EXTENSIONS: &[&str] = &[
    "pps",
    "pot",
    "xlt",
    "one",
    "vsd",
    "vsdx",
    "pub",
    "ott",
    "fodt",
    "fods",
    "otp",
    "ots",
    "odg",
    "otg",
    "odf",
    "odm",
    "odb",
    "sxw",
    "stw",
    "sxc",
    "stc",
    "sxi",
    "sti",
    "sxd",
    "std",
    "sxm",
    "epub",
    "djvu",
    "dvi",
    "ps",
    "tex",
    "bib",
    "log",
    "nfo",
    "cfg",
    "ini",
    "conf",
    "properties",
    "yaml",
    "yml",
    "toml",
    "json",
    "xml",
    "xsd",
    "xsl",
    "xslt",
    "svg",
    "mht",
    "tif",
    "tiff",
    "avif",
    "heic",
    "heif",
    "jp2",
    "j2k",
    "jxl",
    "ppm",
    "pgm",
    "pbm",
    "pnm",
    "tga",
    "pcx",
    "ico",
    "icns",
    "dds",
    "exr",
    "hdr",
    "ai",
    "eps",
    "otf",
    "ttf",
    "ttc",
    "woff",
    "woff2",
    "pfb",
    "pfa",
    "afm",
    "acfm",
    "amfm",
    "pfm",
    "bdf",
    "pcf",
    "sfd",
    "gpl",
    "ase",
    "acb",
    "icc",
    "icm",
    "flac",
    "ogg",
    "oga",
    "opus",
    "m4a",
    "aac",
    "aiff",
    "aif",
    "aifc",
    "wma",
    "ape",
    "wv",
    "mpc",
    "mid",
    "midi",
    "kar",
    "mov",
    "qt",
    "m4v",
    "webm",
    "avi",
    "wmv",
    "mpg",
    "mpeg",
    "m2v",
    "mts",
    "m2ts",
    "ts",
    "mxf",
    "vob",
    "ogv",
    "3gp",
    "3g2",
    "asf",
    "flv",
    "f4v",
    "srt",
    "vtt",
    "ass",
    "ssa",
    "sub",
    "sbv",
    "smi",
    "sami",
    "dng",
    "cr2",
    "cr3",
    "nef",
    "nrw",
    "arw",
    "srf",
    "sr2",
    "raf",
    "orf",
    "rw2",
    "pef",
    "ptx",
    "x3f",
    "3fr",
    "fff",
    "iiq",
    "kdc",
    "dcr",
    "mos",
    "mrw",
    "rwl",
    "erf",
    "mef",
    "cap",
    "eip",
    "7z",
    "zip",
    "tar",
    "gz",
    "tgz",
    "bz2",
    "tbz",
    "tbz2",
    "xz",
    "txz",
    "zst",
    "zstd",
    "lz4",
    "lz",
    "lzip",
    "lzma",
    "br",
    "cab",
    "arj",
    "lzh",
    "lha",
    "ace",
    "arc",
    "zoo",
    "sit",
    "sitx",
    "sea",
    "hqx",
    "bin",
    "uu",
    "uue",
    "xxe",
    "yenc",
    "par2",
    "sfv",
    "crc",
    "md5",
    "sha1",
    "sha256",
    "sha512",
    "eml",
    "msg",
    "vcf",
    "ics",
];

fn move_risk(is_directory: bool, extension: &str) -> (bool, &'static str) {
    if is_directory {
        return (true, "directory");
    }
    if matches!(
        extension,
        "exe"
            | "com"
            | "msi"
            | "msp"
            | "bat"
            | "cmd"
            | "ps1"
            | "vbs"
            | "js"
            | "wsf"
            | "reg"
            | "scr"
            | "msix"
            | "appx"
            | "py"
            | "sh"
    ) {
        return (true, "program");
    }
    if matches!(
        extension,
        "lnk"
            | "url"
            | "doc"
            | "docx"
            | "docm"
            | "dot"
            | "dotx"
            | "dotm"
            | "xls"
            | "xlsx"
            | "xlsm"
            | "xlsb"
            | "xltx"
            | "xltm"
            | "ppt"
            | "pptx"
            | "pptm"
            | "ppsx"
            | "ppsm"
            | "potx"
            | "potm"
            | "odt"
            | "ods"
            | "odp"
            | "pdf"
            | "rtf"
            | "txt"
            | "md"
            | "csv"
            | "tsv"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "bmp"
            | "webp"
            | "mp3"
            | "wav"
            | "mp4"
            | "mkv"
    ) || APPROVED_STANDALONE_EXTENSIONS.contains(&extension)
    {
        return (false, "standalone");
    }
    (true, "relatedFiles")
}

fn reject_reparse_path(path: &Path) -> Result<(), String> {
    for ancestor in path
        .ancestors()
        .filter(|path| path.has_root())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if is_reparse_point(&metadata) => {
                return Err(format!(
                    "Moving through a symbolic link or reparse point is not allowed: {}",
                    display_path(ancestor)
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Cannot inspect path {}: {error}",
                    display_path(ancestor)
                ))
            }
        }
    }
    Ok(())
}

fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    false
}

fn reject_reparse_tree(path: &Path) -> Result<(), String> {
    reject_reparse_path(path)?;
    let mut pending = vec![path.to_owned()];
    while let Some(path) = pending.pop() {
        let metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
        if is_reparse_point(&metadata) {
            return Err(format!(
                "The source contains a symbolic link or reparse point: {}",
                display_path(&path)
            ));
        }
        if metadata.is_dir() {
            for entry in fs::read_dir(&path).map_err(|error| error.to_string())? {
                pending.push(entry.map_err(|error| error.to_string())?.path());
            }
        }
    }
    Ok(())
}

pub(crate) fn move_without_replacing(source: &Path, destination: &Path) -> Result<(), String> {
    move_with(source, destination, move_path_platform)
}

#[cfg(windows)]
pub(crate) fn notify_source_moved(source: &Path, destination: &Path) {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_CREATE, SHCNE_DELETE, SHCNE_MKDIR, SHCNE_RMDIR, SHCNE_UPDATEDIR,
        SHCNF_FLUSHNOWAIT, SHCNF_PATHW,
    };

    let notify = |event, path: &Path| {
        let path = HSTRING::from(display_path(path));
        unsafe {
            SHChangeNotify(
                event,
                SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
                Some(path.as_ptr().cast()),
                None,
            );
        }
    };
    // Publish both endpoints. This also applies to transfers between volumes.
    let (removed, created) = if destination.is_dir() {
        (SHCNE_RMDIR, SHCNE_MKDIR)
    } else {
        (SHCNE_DELETE, SHCNE_CREATE)
    };
    notify(removed, source);
    notify(created, destination);
    // Refresh the containing views, including the desktop if it was the source.
    for parent in [source.parent(), destination.parent()]
        .into_iter()
        .flatten()
    {
        notify(SHCNE_UPDATEDIR, parent);
    }
}

fn move_with(
    source: &Path,
    destination: &Path,
    move_path: impl Fn(&Path, &Path, bool) -> std::io::Result<()>,
) -> Result<(), String> {
    reject_reparse_path(source)?;
    reject_reparse_path(destination)?;
    let describe = |error| {
        format!(
            "Could not move {} to {}: {error}",
            display_path(source),
            display_path(destination)
        )
    };
    match move_path(source, destination, false) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {}
        Err(error) => return Err(describe(error)),
    }
    let metadata = fs::symlink_metadata(source).map_err(describe)?;
    if !metadata.is_file() {
        return Err(format!("Cannot safely move directory {} across volumes. Choose a directory on the same volume, or keep the source in place.", display_path(source)));
    }
    let parent = destination
        .parent()
        .ok_or("The move destination has no parent directory")?;
    let stage = parent.join(format!(".desktopgo-move-{}", Uuid::new_v4()));
    fs::create_dir(&stage).map_err(describe)?;
    let staged = stage.join(
        source
            .file_name()
            .ok_or("The source path has no file name")?,
    );
    let result = transfer_staged(source, destination, &staged, &move_path);
    // Only remove an empty directory reserved by this operation. Recovery copies stay intact.
    let _ = fs::remove_dir(&stage);
    result
}

fn transfer_staged(
    source: &Path,
    destination: &Path,
    staged: &Path,
    move_path: &impl Fn(&Path, &Path, bool) -> std::io::Result<()>,
) -> Result<(), String> {
    let transfer = move_path(source, staged, true);
    if let Err(error) = transfer {
        let staged_status = match fs::symlink_metadata(staged) {
            Ok(_) => format!(
                " Any partial transfer is available at {} for recovery.",
                display_path(staged)
            ),
            Err(metadata_error) if metadata_error.kind() == std::io::ErrorKind::NotFound => {
                String::new()
            }
            Err(metadata_error) => format!(
                " The staging path {} could not be checked: {metadata_error}.",
                display_path(staged)
            ),
        };
        return Err(format!(
            "Could not transfer {} to {}: {error}. The original remains at {}.{staged_status}",
            display_path(source),
            display_path(destination),
            display_path(source)
        ));
    }
    // Windows can report success for a cross-volume copy even when source deletion failed.
    if !is_missing(source) {
        return Err(format!(
            "Windows could not remove the original at {}. The transfer copy remains at {}.",
            display_path(source),
            display_path(staged)
        ));
    }
    if let Err(error) = move_path(staged, destination, false) {
        if move_path(staged, source, true).is_ok() && is_missing(staged) && !is_missing(source) {
            return Err(format!(
                "Could not publish {}: {error}. The source was restored to {}.",
                display_path(destination),
                display_path(source)
            ));
        }
        return Err(format!(
            "Could not publish {}: {error}. Check {} and {} for recovery.",
            display_path(destination),
            display_path(source),
            display_path(staged)
        ));
    }
    Ok(())
}

fn is_missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
}

#[cfg(windows)]
fn move_path_platform(source: &Path, destination: &Path, allow_copy: bool) -> std::io::Result<()> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_COPY_ALLOWED, MOVEFILE_WRITE_THROUGH,
    };

    let mut flags = MOVEFILE_WRITE_THROUGH;
    if allow_copy {
        flags |= MOVEFILE_COPY_ALLOWED;
    }
    unsafe { MoveFileExW(&HSTRING::from(source), &HSTRING::from(destination), flags) }
        .map_err(|error| std::io::Error::from_raw_os_error(error.code().0 & 0xffff))
}

#[cfg(not(windows))]
fn move_path_platform(
    _source: &Path,
    _destination: &Path,
    _allow_copy: bool,
) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!("desktopgo-{label}-{}", Uuid::new_v4()));
            fs::create_dir(&path).expect("create isolated test directory");
            Self(path)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn shortcuts_and_common_documents_can_move_without_extra_confirmation() {
        for extension in [
            "lnk", "url", "doc", "docx", "docm", "xlsx", "xlsm", "pptx", "pptm", "pdf", "odt",
            "csv", "md",
        ] {
            assert_eq!(
                move_risk(false, extension),
                (false, "standalone"),
                "{extension}"
            );
        }
    }

    #[test]
    fn approved_standalone_extensions_move_without_extra_confirmation() {
        assert_eq!(APPROVED_STANDALONE_EXTENSIONS.len(), 202);
        let unique_extensions = APPROVED_STANDALONE_EXTENSIONS
            .iter()
            .copied()
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(
            unique_extensions.len(),
            APPROVED_STANDALONE_EXTENSIONS.len()
        );

        for extension in APPROVED_STANDALONE_EXTENSIONS {
            assert_eq!(
                move_risk(false, extension),
                (false, "standalone"),
                "{extension}"
            );
        }
    }

    #[test]
    fn directories_programs_scripts_and_potentially_dependent_files_still_require_confirmation() {
        assert_eq!(move_risk(true, "docx"), (true, "directory"));
        for extension in ["exe", "msi", "cmd", "ps1"] {
            assert_eq!(
                move_risk(false, extension),
                (true, "program"),
                "{extension}"
            );
        }
        for extension in ["html", "unknown"] {
            assert_eq!(
                move_risk(false, extension),
                (true, "relatedFiles"),
                "{extension}"
            );
        }
    }

    #[test]
    fn partial_cross_volume_copy_reports_recovery_path_and_keeps_original() {
        let directory = TestDirectory::new("move-partial");
        let source = directory.0.join("source.txt");
        let destination = directory.0.join("destination.txt");
        let stage = directory.0.join("staged.txt");
        fs::write(&source, b"original contents").unwrap();

        let result = transfer_staged(&source, &destination, &stage, &|_, staged, allow_copy| {
            assert!(allow_copy);
            fs::write(staged, b"partial").unwrap();
            Err(std::io::Error::from(std::io::ErrorKind::Other))
        });

        let error = result.unwrap_err();
        assert!(error.contains(&display_path(&stage)));
        assert_eq!(fs::read(&source).unwrap(), b"original contents");
        assert_eq!(fs::read(&stage).unwrap(), b"partial");
        assert!(!destination.exists());
    }

    #[test]
    fn publish_conflict_restores_source_without_overwriting_concurrent_destination() {
        let directory = TestDirectory::new("move-conflict");
        let source = directory.0.join("source.txt");
        let destination = directory.0.join("destination.txt");
        let stage = directory.0.join("staged.txt");
        fs::write(&source, b"original contents").unwrap();

        let result = transfer_staged(&source, &destination, &stage, &|from, to, allow_copy| {
            if from == source && to == stage {
                assert!(allow_copy);
                fs::copy(from, to)?;
                fs::remove_file(from)?;
                return Ok(());
            }
            if from == stage && to == destination {
                fs::write(to, b"concurrent destination")?;
                return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists));
            }
            assert_eq!(from, stage);
            assert_eq!(to, source);
            assert!(allow_copy);
            fs::copy(from, to)?;
            fs::remove_file(from)
        });

        let error = result.unwrap_err();
        assert!(error.contains("source was restored"));
        assert_eq!(fs::read(&source).unwrap(), b"original contents");
        assert_eq!(fs::read(&destination).unwrap(), b"concurrent destination");
        assert!(!stage.exists());
    }

    #[test]
    fn move_never_replaces_an_existing_destination() {
        let directory = TestDirectory::new("move-no-replace");
        let source = directory.0.join("source.txt");
        let destination = directory.0.join("destination.txt");
        fs::write(&source, b"source contents").unwrap();
        fs::write(&destination, b"existing destination").unwrap();

        assert!(move_without_replacing(&source, &destination).is_err());
        assert_eq!(fs::read(&source).unwrap(), b"source contents");
        assert_eq!(fs::read(&destination).unwrap(), b"existing destination");
    }

    #[test]
    fn source_and_destination_cannot_be_ancestors_of_each_other() {
        let directory = TestDirectory::new("move-relationship");
        let source = directory.0.join("source");
        fs::create_dir(&source).unwrap();
        let descendant = source.join("nested");

        assert!(check_path_relationship(&source, &descendant).is_err());
        assert!(check_path_relationship(&descendant, &source).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn cross_volume_file_move_and_rollback_use_temporary_files() {
        let source_dir = TestDirectory::new("move-cross-source");
        let current_volume = std::env::current_exe()
            .unwrap()
            .components()
            .next()
            .map(|component| component.as_os_str().to_owned());
        let temp_volume = std::env::temp_dir()
            .components()
            .next()
            .map(|component| component.as_os_str().to_owned());
        if current_volume == temp_volume {
            return;
        }
        let destination_dir = std::env::current_dir()
            .unwrap()
            .join(format!(".desktopgo-cross-volume-{}", Uuid::new_v4()));
        fs::create_dir(&destination_dir).unwrap();
        let destination_guard = TestDirectory(destination_dir.clone());
        let source = source_dir.0.join("temporary.txt");
        let destination = destination_guard.0.join("temporary.txt");
        fs::write(&source, b"cross-volume test data").unwrap();

        move_without_replacing(&source, &destination).unwrap();
        assert!(!source.exists());
        assert_eq!(fs::read(&destination).unwrap(), b"cross-volume test data");
        move_without_replacing(&destination, &source).unwrap();
        assert!(!destination.exists());
        assert_eq!(fs::read(&source).unwrap(), b"cross-volume test data");
    }
}
