//! The NSIS installer and Windows settings share one HKCU Run entry and one app preference.

use std::io;
#[cfg(any(not(debug_assertions), test))]
use std::path::Path;
#[cfg(not(debug_assertions))]
use std::sync::Mutex;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;
#[cfg(not(debug_assertions))]
use winreg::RegValue;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVAL_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
#[cfg(not(debug_assertions))]
const DISABLED_VALUE: &str = "AutoStartDisabled";
#[cfg(not(debug_assertions))]
static PREF_UPDATES: Mutex<()> = Mutex::new(());

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn user_registry() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

fn read<T>(key: &str, get: impl FnOnce(RegKey) -> io::Result<T>) -> io::Result<Option<T>> {
    optional(user_registry().open_subkey_with_flags(key, KEY_READ))?
        .map(|key| optional(get(key)))
        .transpose()
        .map(Option::flatten)
}

#[cfg(not(debug_assertions))]
fn product_key(product: &str) -> String {
    format!(r"Software\Aixbox\{product}")
}

fn registered_command(product: &str) -> io::Result<Option<String>> {
    read(RUN_KEY, |key| key.get_value(product))
}

fn is_release_command(command: &str) -> bool {
    !command.trim().is_empty()
        && !command
            .to_ascii_lowercase()
            .replace('/', "\\")
            .contains("\\target\\debug\\")
}

// StartupApproved is Explorer-owned and has no public Win32 query API for Run
// entries. Recognize enabled states conservatively and leave all bytes untouched.
fn approval_allows_startup(value: Option<&[u8]>) -> bool {
    match value {
        None => true,
        Some(bytes) => matches!(bytes, [2 | 6, 0, 0, 0, ..]) && bytes.len() == 12,
    }
}

fn windows_allows_startup(product: &str) -> io::Result<bool> {
    let approval = read(APPROVAL_KEY, |key| key.get_raw_value(product))?;
    Ok(approval_allows_startup(
        approval.as_ref().map(|value| value.bytes.as_slice()),
    ))
}

pub(crate) fn is_enabled(product: &str) -> Result<bool, String> {
    (|| {
        Ok(registered_command(product)?
            .as_deref()
            .is_some_and(is_release_command)
            && windows_allows_startup(product)?)
    })()
    .map_err(|error: io::Error| format!("无法读取 Windows 开机自启状态：{error}"))
}

fn delete_run_entry(product: &str) -> io::Result<()> {
    if let Some(run) = optional(user_registry().open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE))? {
        optional(run.delete_value(product))?;
    }
    Ok(())
}

#[cfg(debug_assertions)]
pub(crate) fn remove_debug_registration(product: &str) -> io::Result<()> {
    if registered_command(product)?.is_some_and(|command| !is_release_command(&command)) {
        delete_run_entry(product)?;
    }
    Ok(())
}

#[cfg(any(not(debug_assertions), test))]
fn launch_command(executable: &Path) -> String {
    format!(
        "\"{}\" {}",
        executable.display(),
        crate::startup::HIDDEN_LAUNCH_FLAG
    )
}

#[cfg(not(debug_assertions))]
fn write_run_entry(product: &str) -> io::Result<()> {
    let command = launch_command(&std::env::current_exe()?);
    let (key, _) = user_registry().create_subkey(RUN_KEY)?;
    key.set_value(product, &command)
}

#[cfg(not(debug_assertions))]
fn restore_preference(key: &RegKey, previous: Option<RegValue>) -> io::Result<()> {
    match previous {
        Some(previous) => key.set_raw_value(DISABLED_VALUE, &previous),
        None => optional(key.delete_value(DISABLED_VALUE)).map(|_| ()),
    }
}

#[cfg(not(debug_assertions))]
pub(crate) fn set_enabled(product: &str, enabled: bool) -> Result<(), String> {
    let _update = PREF_UPDATES.lock().map_err(|e| e.to_string())?;
    write_preference(product, enabled)
}

#[cfg(not(debug_assertions))]
fn write_preference(product: &str, enabled: bool) -> Result<(), String> {
    let (key, _) = user_registry()
        .create_subkey(product_key(product))
        .map_err(|e| e.to_string())?;
    let previous = optional(key.get_raw_value(DISABLED_VALUE)).map_err(|e| e.to_string())?;
    key.set_value(DISABLED_VALUE, &u32::from(!enabled))
        .map_err(|e| e.to_string())?;
    let result = if enabled {
        write_run_entry(product)
    } else {
        delete_run_entry(product)
    };
    if let Err(error) = result {
        return match restore_preference(&key, previous) {
            Ok(()) => Err(format!("无法更新 Windows 开机自启配置：{error}")),
            Err(rollback) => Err(format!(
                "无法更新 Windows 开机自启配置：{error}，恢复偏好失败：{rollback}"
            )),
        };
    }
    Ok(())
}

/// Previous releases wrote off to settings.json and the installer wrote to HKCU.
/// Import only a legacy opt-out. A missing Run entry and Windows' approval stay intact.
#[cfg(not(debug_assertions))]
pub(crate) fn migrate_legacy_opt_out(
    product: &str,
    read_saved: impl FnOnce() -> Option<bool>,
) -> Result<(), String> {
    let _update = PREF_UPDATES.lock().map_err(|e| e.to_string())?;
    let preference = read(&product_key(product), |key| key.get_value(DISABLED_VALUE))
        .map_err(|e| e.to_string())?;
    match opt_out_action(preference, read_saved) {
        OptOutAction::Import => write_preference(product, false),
        OptOutAction::RemoveEntry => delete_run_entry(product).map_err(|e| e.to_string()),
        OptOutAction::Keep => Ok(()),
    }
}

#[cfg(any(not(debug_assertions), test))]
#[derive(Debug, PartialEq, Eq)]
enum OptOutAction {
    Import,
    RemoveEntry,
    Keep,
}

#[cfg(any(not(debug_assertions), test))]
fn opt_out_action(
    preference: Option<u32>,
    read_saved: impl FnOnce() -> Option<bool>,
) -> OptOutAction {
    match preference {
        Some(1) => OptOutAction::RemoveEntry,
        Some(_) => OptOutAction::Keep,
        None if read_saved() == Some(false) => OptOutAction::Import,
        None => OptOutAction::Keep,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_windows_approval_independent_from_app_preference() {
        assert!(approval_allows_startup(None));
        for (tag, enabled) in [(2, true), (3, false), (6, true), (7, false), (8, false)] {
            let mut value = [0; 12];
            value[0] = tag;
            assert_eq!(approval_allows_startup(Some(&value)), enabled);
        }
        assert!(!approval_allows_startup(Some(&[2, 0, 0, 0])));
    }

    #[test]
    fn only_imports_old_app_opt_out_when_installer_preference_is_absent() {
        use OptOutAction::*;
        assert_eq!(opt_out_action(None, || Some(false)), Import);
        assert_eq!(opt_out_action(None, || Some(true)), Keep);
        assert_eq!(opt_out_action(None, || None), Keep);
        assert_eq!(
            opt_out_action(Some(1), || panic!("legacy store read")),
            RemoveEntry
        );
        assert_eq!(
            opt_out_action(Some(0), || panic!("legacy store read")),
            Keep
        );
    }

    #[test]
    fn quotes_install_paths_and_launches_silently() {
        let path = r"C:\工具\Desktop Go\desktopgo.exe";
        assert_eq!(
            launch_command(Path::new(path)),
            format!("\"{path}\" --hidden")
        );
        assert!(is_release_command(&launch_command(Path::new(path))));
        assert!(!is_release_command(
            r#""C:\DesktopGo\target\debug\desktopgo.exe" --hidden"#
        ));
    }
}
