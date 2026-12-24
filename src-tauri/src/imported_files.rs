use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use uuid::Uuid;

mod destination;
#[cfg(windows)]
mod directory_move;
mod move_risk;

use move_risk::move_risk;
#[cfg(test)]
use move_risk::APPROVED_STANDALONE_EXTENSIONS;

static IMPORT_DIRECTORY_LOCK: Mutex<()> = Mutex::new(());
const IMPORTED_FILES_DIRECTORY_KEY: &str = "importedFilesDirectory";
pub(crate) const PREVIOUS_DIRECTORIES: &str = "previousImportedFilesDirectories";

// Existing command errors stay strings. A published copy needs explicit
// recovery instead of the ordinary retry/rename flow for a name collision.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ImportError {
    Message(String),
    FolderRecovery {
        #[serde(rename = "folderRecovery")]
        folder_recovery: String,
    },
}

impl From<String> for ImportError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<&str> for ImportError {
    fn from(message: &str) -> Self {
        Self::Message(message.into())
    }
}

impl std::fmt::Display for ImportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(message) => f.write_str(message),
            Self::FolderRecovery { folder_recovery } => f.write_str(folder_recovery),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveReview {
    pub source_path: String,
    pub target_path: String,
    pub requires_confirmation: bool,
    pub reason: String,
    pub allowed: bool,
    pub conflicting_name: Option<String>,
    pub is_directory: bool,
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
    let saved = crate::storage_profile::settings_store(app)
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
    let _guard = IMPORT_DIRECTORY_LOCK
        .lock()
        .map_err(|error| error.to_string())?;
    let value = value.trim();
    let (directory, stored) = if value.is_empty() {
        (default_directory()?, String::new())
    } else {
        let directory = writable_directory(app, Path::new(value))?;
        let stored = display_path(&directory);
        (directory, stored)
    };
    let store = crate::storage_profile::settings_store(app)
        .map_err(|error| format!("Cannot open settings store: {error}"))?;
    let previous = store.get(IMPORTED_FILES_DIRECTORY_KEY);
    // Remember former destinations even when the operation log is cleared or
    // redacted. Backup only matches these against active catalog source paths.
    let old_history = store.get(PREVIOUS_DIRECTORIES);
    if let Some(path) = previous
        .as_ref()
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty() && *v != stored)
    {
        let mut history = old_history
            .as_ref()
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if !history.iter().any(|v| v == path) {
            history.push(path.into());
            store.set(PREVIOUS_DIRECTORIES, serde_json::Value::Array(history));
        }
    }
    store.set(
        IMPORTED_FILES_DIRECTORY_KEY,
        serde_json::Value::String(stored),
    );
    if let Err(error) = store.save() {
        if let Some(value) = old_history {
            store.set(PREVIOUS_DIRECTORIES, value)
        } else {
            store.delete(PREVIOUS_DIRECTORIES);
        }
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
    let profile = app.state::<crate::storage_profile::Profile>();
    let remove_on_uninstall = [&profile.data_root, &profile.local_root];
    let check_uninstall = |path: &Path| -> Result<(), String> {
        for directory in remove_on_uninstall {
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

pub(crate) fn review_source(
    app: &tauri::AppHandle,
    source: &str,
    file_name: Option<&str>,
) -> Result<MoveReview, String> {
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
            conflicting_name: None,
            is_directory: false,
        });
    }
    let _guard = IMPORT_DIRECTORY_LOCK
        .lock()
        .map_err(|error| error.to_string())?;
    let prepared = prepare_move(app, Path::new(trimmed))?;
    let (target, conflicting_name) = destination::planned_destination(
        &prepared.directory,
        prepared.name()?,
        prepared.is_directory,
        file_name,
    )?;
    Ok(MoveReview {
        source_path: display_path(&prepared.source),
        target_path: display_path(&target),
        requires_confirmation: prepared.risk.0,
        reason: prepared.risk.1.to_string(),
        allowed: true,
        conflicting_name,
        is_directory: prepared.is_directory,
    })
}

struct PreparedMove {
    source: PathBuf,
    directory: PathBuf,
    is_directory: bool,
    risk: (bool, &'static str),
}

impl PreparedMove {
    fn name(&self) -> Result<&std::ffi::OsStr, String> {
        self.source
            .file_name()
            .ok_or_else(|| "The source path has no file name".to_string())
    }
}

fn prepare_move(app: &tauri::AppHandle, source: &Path) -> Result<PreparedMove, String> {
    validate_local_path(source)?;
    reject_reparse_path(source)?;
    let source =
        fs::canonicalize(source).map_err(|error| format!("Cannot resolve source path: {error}"))?;
    let configured = configured_directory(app)?;
    check_path_relationship(&source, &configured)?;
    let directory = writable_directory(app, &configured)?;
    check_path_relationship(&source, &directory)?;
    let is_directory = source.is_dir();
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let risk = move_risk(is_directory, &extension);
    Ok(PreparedMove {
        source,
        directory,
        is_directory,
        risk,
    })
}

pub(crate) fn move_source(
    app: &tauri::AppHandle,
    source: &Path,
    expected_destination: &Path,
    confirmed: bool,
    confirmed_reason: &str,
) -> Result<PathBuf, ImportError> {
    let _guard = IMPORT_DIRECTORY_LOCK
        .lock()
        .map_err(|error| error.to_string())?;
    if !move_dropped_files_enabled(app) {
        return Err("Moving dropped files is disabled in Settings".into());
    }
    let prepared = prepare_move(app, source)?;
    if prepared.risk.0 && (!confirmed || confirmed_reason != prepared.risk.1) {
        return Err("This item cannot move without explicit move confirmation".into());
    }
    let destination = destination::revalidate_destination(
        &prepared.directory,
        prepared.name()?,
        prepared.is_directory,
        expected_destination,
    )?;
    reject_reparse_tree(&prepared.source)?;
    move_without_replacing(&prepared.source, &destination)?;
    Ok(PathBuf::from(display_path(&destination)))
}

pub(crate) fn move_dropped_files_enabled(app: &tauri::AppHandle) -> bool {
    read_file_setting(app, "moveDroppedFiles")
}

#[cfg(windows)]
pub(crate) fn hide_on_icon_drag_out(app: &tauri::AppHandle) -> bool {
    read_file_setting(app, "hideOnIconDragOut")
}

fn read_file_setting(app: &tauri::AppHandle, key: &str) -> bool {
    crate::storage_profile::settings_store(app)
        .ok()
        .and_then(|store| store.get(key))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

pub(crate) fn validate_local_path(path: &Path) -> Result<(), String> {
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

pub(crate) fn reject_reparse_path(path: &Path) -> Result<(), String> {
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
                ));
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

pub(crate) fn move_without_replacing(source: &Path, destination: &Path) -> Result<(), ImportError> {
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
) -> Result<(), ImportError> {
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
        Err(error) => return Err(describe(error).into()),
    }
    let metadata = fs::symlink_metadata(source).map_err(describe)?;
    if is_reparse_point(&metadata) || !(metadata.is_file() || metadata.is_dir()) {
        return Err("只能跨盘移动普通文件和文件夹。".into());
    }
    #[cfg(windows)]
    if metadata.is_dir() {
        return directory_move::transfer(source, destination, &move_path);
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
    result.map_err(ImportError::from)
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
pub(crate) mod tests {
    use super::*;

    pub(crate) struct TestDirectory(pub(crate) PathBuf);

    impl TestDirectory {
        pub(crate) fn new(label: &str) -> Self {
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
