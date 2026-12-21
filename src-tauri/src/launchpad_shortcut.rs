use crate::{request_main_window_show, storage_profile};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_store::StoreExt;

pub(crate) struct LaunchpadShortcutState {
    current: Mutex<Option<String>>,
}

impl Default for LaunchpadShortcutState {
    fn default() -> Self {
        Self {
            current: Mutex::new(None),
        }
    }
}

fn normalize(shortcut: &str) -> Result<String, String> {
    let trimmed = shortcut.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空。".to_string());
    }

    let parsed: Shortcut = trimmed
        .parse()
        .map_err(|error| format!("无效快捷键：{}", error))?;

    if parsed.mods.is_empty() {
        return Err("快捷键至少需要一个修饰键，例如 Ctrl、Alt、Shift。".to_string());
    }

    Ok(parsed.into_string())
}

fn register_handler(app: &tauri::AppHandle, shortcut: &str) -> Result<String, String> {
    let normalized = normalize(shortcut)?;
    let handle = app.clone();

    app.global_shortcut()
        .on_shortcut(normalized.as_str(), move |_app, _shortcut, event| {
            if event.state != ShortcutState::Released {
                return;
            }
            request_main_window_show(&handle);
        })
        .map_err(|error| format!("无法注册启动台快捷键 `{}`：{}", normalized, error))?;

    Ok(normalized)
}

fn read_saved(app: &tauri::AppHandle) -> Option<String> {
    app.store(storage_profile::settings_store_path())
        .ok()
        .and_then(|store| {
            store
                .get("launchpadShortcut")
                .and_then(|value| value.as_str().map(str::to_owned))
        })
}

fn persist(app: &tauri::AppHandle, shortcut: &str) {
    if let Ok(store) = app.store(storage_profile::settings_store_path()) {
        store.set("launchpadShortcut", shortcut.to_string());
        let _ = store.save();
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle) {
    let default = crate::edition::for_product(&app.package_info().name).shortcut;
    let saved = read_saved(app);
    let saved_shortcut = saved.as_deref().unwrap_or(default);
    let shortcut_state = app.state::<LaunchpadShortcutState>();

    match update_registration(app, shortcut_state.inner(), saved_shortcut) {
        Ok(normalized) => {
            log::info!("Launchpad shortcut registered: {normalized}");
            if normalized != saved_shortcut {
                persist(app, &normalized);
            }
        }
        Err(error) => {
            eprintln!(
                "Warning: Failed to register saved launchpad shortcut `{}`: {}",
                saved_shortcut, error
            );

            if saved_shortcut == default {
                return;
            }

            match update_registration(app, shortcut_state.inner(), default) {
                Ok(normalized) => {
                    log::info!("Fallback launchpad shortcut registered: {normalized}");
                    persist(app, &normalized);
                }
                Err(fallback_error) => eprintln!(
                    "Warning: Failed to register default launchpad shortcut `{default}`: {fallback_error}"
                ),
            }
        }
    }
}

pub(crate) fn update_registration(
    app: &tauri::AppHandle,
    shortcut_state: &LaunchpadShortcutState,
    shortcut: &str,
) -> Result<String, String> {
    let normalized = normalize(shortcut)?;
    let mut current = shortcut_state
        .current
        .lock()
        .map_err(|_| "无法锁定当前启动台快捷键状态。".to_string())?;

    if current.as_deref() == Some(normalized.as_str()) {
        return Ok(normalized);
    }

    register_handler(app, &normalized)?;

    if let Some(previous) = current.as_deref() {
        if let Err(error) = app.global_shortcut().unregister(previous) {
            let _ = app.global_shortcut().unregister(normalized.as_str());
            return Err(format!(
                "无法卸载旧的启动台快捷键 `{}`：{}",
                previous, error
            ));
        }
    }

    *current = Some(normalized.clone());
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_editions_have_distinct_valid_defaults() {
        let defaults = |config: &str| {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            crate::edition::for_product(config["productName"].as_str().unwrap())
        };
        let release = defaults(include_str!("../tauri.conf.json"));
        let test = defaults(include_str!("../tauri.nsis.test.conf.json"));
        assert_eq!(release.shortcut, "Ctrl+Space");
        assert_eq!(test.shortcut, "Ctrl+Alt+Space");
        assert_ne!(
            normalize(release.shortcut).unwrap(),
            normalize(test.shortcut).unwrap()
        );
        assert_ne!(release.cli, test.cli);
    }

    #[test]
    fn normalize_requires_a_modifier() {
        assert!(normalize("Space").is_err());
    }
}
