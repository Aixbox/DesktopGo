use crate::{storage_profile, window::search::SearchWindow};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

#[derive(Clone, Default, serde::Serialize)]
pub(crate) struct ShortcutStatus {
    active: Option<String>,
    unavailable: Vec<String>,
    #[serde(skip)]
    notified: bool,
}

#[derive(Default)]
pub(crate) struct LaunchpadShortcutState(Mutex<ShortcutStatus>);

impl LaunchpadShortcutState {
    fn lock(&self) -> std::sync::MutexGuard<'_, ShortcutStatus> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(crate) fn status(&self) -> ShortcutStatus {
        self.lock().clone()
    }

    pub(crate) fn needs_attention(&self) -> bool {
        !self.lock().unavailable.is_empty()
    }

    pub(crate) fn take_notice(&self, visible: bool) -> Option<ShortcutStatus> {
        let mut status = self.lock();
        if !visible || status.notified || status.unavailable.is_empty() {
            return None;
        }
        status.notified = true;
        Some(status.clone())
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

fn on_shortcut(app: &impl SearchWindow, _shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state == ShortcutState::Released {
        app.request_search_window();
    }
}

fn register_handler(app: &tauri::AppHandle, normalized: &str) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(normalized, on_shortcut)
        .map_err(|error| format!("无法注册启动台快捷键 {normalized}：{error}"))
}

fn read_saved(app: &tauri::AppHandle) -> Option<String> {
    storage_profile::settings_store(app).ok().and_then(|store| {
        store
            .get("launchpadShortcut")
            .and_then(|value| value.as_str().map(str::to_owned))
    })
}

fn persist(app: &tauri::AppHandle, shortcut: &str) {
    if let Ok(store) = storage_profile::settings_store(app) {
        store.set("launchpadShortcut", shortcut.to_string());
        let _ = store.save();
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle) {
    let default = crate::edition::for_product(&app.package_info().name).shortcut;
    let saved = read_saved(app);
    let state = app.state::<LaunchpadShortcutState>();
    *state.lock() = register_on_startup(
        saved.as_deref().unwrap_or(default),
        default,
        |shortcut| register_handler(app, shortcut),
        |shortcut| persist(app, shortcut),
    );
}

// 注册失败仍返回可用的启动状态。备用键仅在本次运行中生效，避免覆盖用户配置。
fn register_on_startup(
    requested: &str,
    default: &str,
    mut register: impl FnMut(&str) -> Result<(), String>,
    persist: impl FnOnce(&str),
) -> ShortcutStatus {
    let mut status = ShortcutStatus::default();
    for shortcut in [requested, default] {
        let key = match normalize(shortcut) {
            Ok(key) => key,
            Err(error) => {
                log::warn!("Invalid launchpad shortcut: {error}");
                status.unavailable.push(shortcut.to_owned());
                continue;
            }
        };
        if status.unavailable.contains(&key) {
            break;
        }
        if let Err(error) = register(&key) {
            log::warn!("Launchpad shortcut unavailable: {error}");
            status.unavailable.push(key);
            continue;
        }
        log::info!("Launchpad shortcut registered: {key}");
        if status.unavailable.is_empty() && key != requested {
            persist(&key);
        }
        status.active = Some(key);
        break;
    }
    status
}

pub(crate) fn update_registration(
    app: &tauri::AppHandle,
    shortcut_state: &LaunchpadShortcutState,
    shortcut: &str,
) -> Result<String, String> {
    let mut status = shortcut_state.lock();
    let recovering = !status.unavailable.is_empty();
    let normalized = status.update(
        shortcut,
        |key| register_handler(app, key),
        |key| {
            app.global_shortcut()
                .unregister(key)
                .map_err(|e| e.to_string())
        },
    )?;
    drop(status);
    if recovering {
        let _ = app.emit_to("main", "desktopgo:launchpad-shortcut-restored", ());
    }
    Ok(normalized)
}

impl ShortcutStatus {
    fn update(
        &mut self,
        shortcut: &str,
        register: impl FnOnce(&str) -> Result<(), String>,
        mut unregister: impl FnMut(&str) -> Result<(), String>,
    ) -> Result<String, String> {
        let normalized = normalize(shortcut)?;
        if self.active.as_deref() != Some(&normalized) {
            register(&normalized)?;
            if let Some(previous) = self.active.as_deref() {
                if let Err(error) = unregister(previous) {
                    let _ = unregister(&normalized);
                    return Err(format!("无法卸载旧的启动台快捷键 {previous}：{error}"));
                }
            }
            self.active = Some(normalized.clone());
        }
        self.unavailable.clear();
        Ok(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_release_requests_only_the_standalone_search_window() {
        #[derive(Default)]
        struct Windows(std::cell::Cell<usize>);

        impl SearchWindow for Windows {
            fn request_search_window(&self) {
                self.0.set(self.0.get() + 1);
            }
        }

        for key in ["Ctrl+Space", "Ctrl+Shift+Space", "Ctrl+Alt+Space", "Alt+K"] {
            let windows = Windows::default();
            let shortcut: Shortcut = normalize(key).unwrap().parse().unwrap();
            let event = |state| ShortcutEvent {
                id: shortcut.id(),
                state,
            };
            on_shortcut(&windows, &shortcut, event(ShortcutState::Pressed));
            assert_eq!(windows.0.get(), 0);
            on_shortcut(&windows, &shortcut, event(ShortcutState::Released));
            assert_eq!(windows.0.get(), 1);
        }
    }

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

    fn occupied(_: &str) -> Result<(), String> {
        Err("HotKey already registered".into())
    }

    fn no_overwrite(_: &str) {
        panic!("a temporary fallback must not replace the user's preference");
    }

    #[test]
    fn occupied_defaults_show_even_on_hidden_startup_and_notify_once_when_visible() {
        for product in ["DesktopGo", "DesktopGo Test", "DesktopGo Dev"] {
            let default = crate::edition::for_product(product).shortcut;
            let saved = normalize(default).unwrap();
            let mut attempts = Vec::new();
            let status = register_on_startup(
                &saved,
                default,
                |key| {
                    attempts.push(key.to_owned());
                    occupied(key)
                },
                no_overwrite,
            );
            let state = LaunchpadShortcutState(Mutex::new(status));
            assert_eq!(attempts, std::slice::from_ref(&saved));
            for hidden in [false, true] {
                assert!(crate::startup::should_show_on_launch(
                    hidden,
                    state.needs_attention()
                ));
            }
            assert!(state.take_notice(false).is_none());
            let notice = state.take_notice(true).unwrap();
            assert_eq!(
                serde_json::to_value(notice).unwrap(),
                serde_json::json!({
                    "active": null, "unavailable": [saved]
                })
            );
            assert!(state.take_notice(true).is_none());
            assert!(state.needs_attention());
        }
    }

    #[test]
    fn dev_uses_its_own_fallback_when_the_installed_app_owns_the_saved_key() {
        let default = crate::edition::for_product("DesktopGo Dev").shortcut;
        let status = register_on_startup(
            "control+Space",
            default,
            |key| match key {
                "control+Space" | "control+alt+Space" => occupied(key),
                _ => Ok(()),
            },
            no_overwrite,
        );
        assert_eq!(status.unavailable, ["control+Space"]);
        assert_eq!(status.active, Some(normalize("Ctrl+Shift+Space").unwrap()));
    }

    #[test]
    fn working_shortcut_keeps_normal_startup_and_normalization() {
        let mut saved = String::new();
        let status =
            register_on_startup("Ctrl+K", "Ctrl+Space", |_| Ok(()), |key| saved = key.into());
        assert_eq!(saved, normalize("Ctrl+K").unwrap());
        assert_eq!(status.active.as_deref(), Some(saved.as_str()));
        let state = LaunchpadShortcutState(Mutex::new(status));
        assert!(!crate::startup::should_show_on_launch(
            true,
            state.needs_attention()
        ));
        assert!(crate::startup::should_show_on_launch(
            false,
            state.needs_attention()
        ));
        assert!(state.take_notice(true).is_none());
    }

    #[test]
    fn occupied_custom_and_default_allow_recovery_before_first_show() {
        let status = register_on_startup("Alt+K", "Ctrl+Space", occupied, no_overwrite);
        assert_eq!(status.unavailable, ["alt+KeyK", "control+Space"]);
        assert!(status.active.is_none());
        let state = LaunchpadShortcutState(Mutex::new(status));
        state
            .lock()
            .update("Alt+P", |_| Ok(()), |_| panic!())
            .unwrap();
        assert_eq!(state.status().active.as_deref(), Some("alt+KeyP"));
        assert!(!state.needs_attention());
        assert!(state.take_notice(true).is_none());
    }

    #[test]
    fn temporary_fallback_survives_failed_retry_then_yields_to_saved_key() {
        let mut status = register_on_startup(
            "Alt+K",
            "Ctrl+Alt+Space",
            |key| {
                if key == "alt+KeyK" {
                    occupied(key)
                } else {
                    Ok(())
                }
            },
            no_overwrite,
        );
        assert!(status.update("Alt+K", occupied, |_| panic!()).is_err());
        assert_eq!(status.unavailable, ["alt+KeyK"]);
        assert_eq!(status.active.as_deref(), Some("control+alt+Space"));
        let mut released = vec![];
        status
            .update(
                "Alt+K",
                |_| Ok(()),
                |key| {
                    released.push(key.to_owned());
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(released, ["control+alt+Space"]);
        assert!(status.unavailable.is_empty());
        assert_eq!(status.active.as_deref(), Some("alt+KeyK"));
    }

    #[test]
    fn explicitly_saving_the_fallback_clears_the_warning_without_registering_twice() {
        let mut status = register_on_startup("Space", "Ctrl+Space", |_| Ok(()), no_overwrite);
        assert_eq!(status.unavailable, ["Space"]);
        status
            .update("Ctrl+Space", |_| panic!(), |_| panic!())
            .unwrap();
        assert!(status.unavailable.is_empty());
    }
}
