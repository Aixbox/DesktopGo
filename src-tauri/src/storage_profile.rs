use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::Manager;
use tauri_plugin_store::{Store, StoreExt};

const SETTINGS_STORE_FILE_NAME: &str = "settings.json";
#[cfg(debug_assertions)]
const APP_STATE_DB_FILE_NAME: &str = "app_state.db";

// The installer can remove both data roots. Dev settings and local files have
// historically lived under their respective dev/ subdirectories.
pub(crate) struct Profile {
    pub data_root: PathBuf,
    pub local_root: PathBuf,
}

pub(crate) fn scoped_dir(root: &Path) -> PathBuf {
    if cfg!(debug_assertions) {
        root.join("dev")
    } else {
        root.to_owned()
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle, storage_id: &str) -> Result<(), String> {
    let profile = Profile {
        data_root: app
            .path()
            .data_dir()
            .map_err(|e| e.to_string())?
            .join(storage_id),
        local_root: app
            .path()
            .local_data_dir()
            .map_err(|e| e.to_string())?
            .join(storage_id),
    };
    #[cfg(debug_assertions)]
    {
        seed_file(
            &profile.data_root,
            SETTINGS_STORE_FILE_NAME,
            "settings store",
        )?;
        seed_file(
            &profile.local_root,
            APP_STATE_DB_FILE_NAME,
            "layout database",
        )?;
    }
    app.manage(profile);
    Ok(())
}

fn ensure_parent_dir(path: &Path, label: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Failed to create {label} parent directory {:?}: {error}",
                parent
            )
        })?;
    }
    Ok(())
}

#[cfg(debug_assertions)]
fn seed_file(root: &Path, name: &str, label: &str) -> Result<(), String> {
    let source = root.join(name);
    let target = scoped_dir(root).join(name);
    if target.exists() || !source.exists() {
        return Ok(());
    }

    ensure_parent_dir(&target, label)?;
    std::fs::copy(&source, &target).map_err(|error| {
        format!("Failed to seed {label} file {source:?} -> {target:?}: {error}")
    })?;
    Ok(())
}

// Relative store names already resolve under the installer's application ID.
pub(crate) fn store_dir(app: &tauri::AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        scoped_dir(&app.state::<Profile>().data_root)
    } else {
        PathBuf::new()
    }
}

pub(crate) fn settings_store(
    app: &tauri::AppHandle,
) -> tauri_plugin_store::Result<Arc<Store<tauri::Wry>>> {
    app.store(store_dir(app).join(SETTINGS_STORE_FILE_NAME))
}

pub(crate) fn app_local_data_dir(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let scoped_dir = scoped_dir(&app_handle.state::<Profile>().local_root);
    std::fs::create_dir_all(&scoped_dir).map_err(|error| {
        format!(
            "Failed to create scoped app local data directory {:?}: {error}",
            scoped_dir
        )
    })?;
    Ok(scoped_dir)
}

pub(crate) fn app_local_data_path(
    app_handle: &tauri::AppHandle,
    path: impl AsRef<Path>,
) -> Result<PathBuf, String> {
    let resolved = app_local_data_dir(app_handle)?.join(path);
    ensure_parent_dir(&resolved, "scoped app local data")?;
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_and_release_use_the_original_profile_directories() {
        let root = Path::new("com.aixbox.desktopgo");
        let dir = scoped_dir(root);
        let expected = if cfg!(debug_assertions) {
            root.join("dev")
        } else {
            root.to_owned()
        };
        assert_eq!(dir, expected);
    }
}
