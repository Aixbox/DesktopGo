use crate::{
    edition::{Edition, DOUBLE_CTRL},
    storage_profile,
    window::{search::toggle_search_window, toggle_launchpad_shortcut},
};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

#[cfg(windows)]
pub(crate) mod double_ctrl;
pub(crate) mod pair;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Launchpad,
    Search,
}

impl Target {
    fn normalize(self, shortcut: &str) -> Result<String, String> {
        let ctrl = |s: &str| matches!(s.trim().to_ascii_lowercase().as_str(), "ctrl" | "control");
        if shortcut
            .split_once('+')
            .is_some_and(|(a, b)| ctrl(a) && ctrl(b))
        {
            if self != Self::Search {
                return Err("Ctrl+Ctrl 仅用于独立搜索框。".into());
            }
            if !cfg!(windows) {
                return Err("当前系统不支持连按两次 Ctrl。".into());
            }
            return Ok(DOUBLE_CTRL.into());
        }
        normalize(shortcut)
    }

    fn setting(self) -> &'static str {
        match self {
            Self::Launchpad => "launchpadShortcut",
            Self::Search => "searchShortcut",
        }
    }

    fn dispatch(self, event: ShortcutEvent, launchpad: impl FnOnce(), search: impl FnOnce()) {
        if event.state == ShortcutState::Released {
            match self {
                Self::Launchpad => launchpad(),
                Self::Search => search(),
            }
        }
    }
}

#[derive(Clone, Default, serde::Serialize)]
pub(crate) struct ShortcutStatus {
    active: Option<String>,
    unavailable: Vec<String>,
    #[serde(skip)]
    notified: bool,
}

impl ShortcutStatus {
    // 备用键和暂时不可用的首选键都属于当前入口，避免重启后两个入口争抢同一个键。
    fn reserves(&self, key: &str) -> bool {
        self.active.as_deref() == Some(key) || self.unavailable.first().is_some_and(|k| k == key)
    }
}

#[derive(Default)]
struct Bindings {
    launchpad: ShortcutStatus,
    search: ShortcutStatus,
}

#[derive(Default)]
pub(crate) struct LaunchpadShortcutState(Mutex<Bindings>);

impl LaunchpadShortcutState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Bindings> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(crate) fn status(&self, target: Target) -> ShortcutStatus {
        self.lock().status(target).clone()
    }

    pub(crate) fn needs_attention(&self) -> bool {
        !self.lock().launchpad.unavailable.is_empty()
    }

    pub(crate) fn take_notice(&self, visible: bool) -> Option<ShortcutStatus> {
        let status = &mut self.lock().launchpad;
        if !visible || status.notified || status.unavailable.is_empty() {
            return None;
        }
        status.notified = true;
        Some(status.clone())
    }
}

fn normalize(shortcut: &str) -> Result<String, String> {
    let parsed: Shortcut = shortcut
        .trim()
        .parse()
        .map_err(|_| "快捷键格式无效，请输入修饰键和一个主键。".to_string())?;
    if parsed.mods.is_empty() {
        return Err("快捷键至少需要一个修饰键，例如 Ctrl + Space。".to_string());
    }
    Ok(parsed.into_string())
}

trait ShortcutBackend {
    fn register(&self, target: Target, key: &str) -> Result<(), String>;
    fn unregister(&self, key: &str) -> Result<(), String>;
    fn saved(&self, target: Target) -> Option<String>;
    fn save(&self, target: Target, value: Option<&str>) -> Result<(), String>;
}

// Both the plugin callback and the double-Ctrl message pump must return without
// waiting on registration. Dispatch only the binding that survived setup/update.
fn queue_shortcut(app: &AppHandle, target: Target, key: String, toggle: fn(&AppHandle)) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LaunchpadShortcutState>();
        if state.lock().status(target).active.as_deref() != Some(&key) {
            return;
        }
        // Read visibility and act in one turn, serialized with native show/hide and focus retries.
        let handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || toggle(&handle)) {
            log::warn!("Failed to queue {target:?} shortcut: {error}");
        }
    });
}

impl ShortcutBackend for AppHandle {
    fn register(&self, target: Target, key: &str) -> Result<(), String> {
        #[cfg(windows)]
        if key == DOUBLE_CTRL {
            return double_ctrl::start(self);
        }
        self.global_shortcut()
            .on_shortcut(key, move |app, shortcut, event| {
                // 插件持有注册表锁时执行回调，离开回调后再读取换键结果，避免锁顺序反转。
                let queue = |toggle| queue_shortcut(app, target, shortcut.to_string(), toggle);
                target.dispatch(
                    event,
                    || queue(toggle_launchpad_shortcut),
                    || queue(toggle_search_window),
                );
            })
            .map_err(|error| {
                log::warn!("Failed to register {target:?} shortcut {key}: {error}");
                "该快捷键可能已被占用，请更换组合后重试。".to_string()
            })
    }

    fn unregister(&self, key: &str) -> Result<(), String> {
        #[cfg(windows)]
        if key == DOUBLE_CTRL {
            return double_ctrl::stop();
        }
        self.global_shortcut()
            .unregister(key)
            .map_err(|error| error.to_string())
    }

    fn saved(&self, target: Target) -> Option<String> {
        storage_profile::settings_store(self)
            .ok()?
            .get(target.setting())?
            .as_str()
            .filter(|key| !key.trim().is_empty())
            .map(str::to_owned)
    }

    fn save(&self, target: Target, value: Option<&str>) -> Result<(), String> {
        let save_error = |error| {
            log::error!("Failed to save {target:?} shortcut: {error}");
            "未能保存快捷键，请检查本地设置文件的写入权限。".to_string()
        };
        let store = storage_profile::settings_store(self).map_err(save_error)?;
        let name = target.setting();
        let previous = store.get(name);
        let write = |value: Option<serde_json::Value>| match value {
            Some(value) => store.set(name, value),
            None => {
                store.delete(name);
            }
        };
        write(value.map(serde_json::Value::from));
        if let Err(error) = store.save() {
            // 自动保存也会读取插件缓存，写盘失败时一并还原。
            write(previous);
            return Err(save_error(error));
        }
        Ok(())
    }
}

pub(crate) fn initialize(app: &AppHandle) {
    let edition = crate::edition::for_product(&app.package_info().name);
    let state = app.state::<LaunchpadShortcutState>();
    // The keyboard listener can already be live while we persist the default keys.
    let mut bindings = state.lock();
    *bindings = Bindings::initialize(app, &edition);
}

impl Bindings {
    fn status(&self, target: Target) -> &ShortcutStatus {
        match target {
            Target::Launchpad => &self.launchpad,
            Target::Search => &self.search,
        }
    }

    fn initialize(backend: &impl ShortcutBackend, edition: &Edition) -> Self {
        let mut bindings = Self::default();
        // 先尝试两个首选键，再尝试临时备用键。旧版启动台自定义键优先于新增的搜索键。
        let targets = [
            (Target::Launchpad, edition.shortcut),
            (Target::Search, edition.search_shortcut),
        ];
        for (target, default) in targets {
            let saved = backend.saved(target);
            let requested = saved.as_deref().unwrap_or(default);
            bindings.try_start(backend, target, requested);
            let Some(active) = bindings.status(target).active.as_deref() else {
                continue;
            };
            if saved.as_deref() != Some(active) {
                if let Err(error) = backend.save(target, Some(active)) {
                    log::warn!("Failed to normalize {target:?} shortcut: {error}");
                }
            }
        }
        for (target, default) in targets {
            if bindings.status(target).active.is_none() {
                bindings.try_start(backend, target, default);
            }
        }
        // A different DesktopGo edition may already own the gesture. Keep the
        // preferred key intact and use this edition's chord for this session.
        if bindings.search.active.is_none() && edition.search_fallback != edition.search_shortcut {
            bindings.try_start(backend, Target::Search, edition.search_fallback);
        }
        bindings
    }

    fn pair(&mut self, target: Target) -> (&mut ShortcutStatus, &ShortcutStatus) {
        match target {
            Target::Launchpad => (&mut self.launchpad, &self.search),
            Target::Search => (&mut self.search, &self.launchpad),
        }
    }

    fn try_start(&mut self, backend: &impl ShortcutBackend, target: Target, shortcut: &str) {
        let (status, other) = self.pair(target);
        let key = match target.normalize(shortcut) {
            Ok(key) => key,
            Err(error) => {
                log::warn!("Invalid {target:?} shortcut: {error}");
                status.unavailable.push(shortcut.to_owned());
                return;
            }
        };
        if status.unavailable.contains(&key) {
            return;
        }
        if other.reserves(&key) {
            log::warn!("{target:?} shortcut conflicts with the other binding: {key}");
            status.unavailable.push(key);
            return;
        }
        if let Err(error) = backend.register(target, &key) {
            log::warn!("{target:?} shortcut unavailable: {error}");
            status.unavailable.push(key);
            return;
        }
        log::info!("{target:?} shortcut registered: {key}");
        status.active = Some(key);
    }

    fn update(
        &mut self,
        backend: &impl ShortcutBackend,
        target: Target,
        shortcut: &str,
    ) -> Result<String, String> {
        let key = target.normalize(shortcut)?;
        let (status, other) = self.pair(target);
        let changed = status.active.as_deref() != Some(&key);
        // 旧启动台键和新搜索默认键相同且被外部占用时，释放后仍应允许原入口重试。
        let retrying_launchpad =
            target == Target::Launchpad && status.unavailable.first() == Some(&key);
        if changed && other.reserves(&key) && !retrying_launchpad {
            return Err("启动台与独立搜索框不能使用同一个快捷键。".into());
        }
        // 保留旧键，直到新键注册和持久化均成功。回滚时恢复保存的首选键，而非临时备用键。
        let previous = backend.saved(target);
        if changed {
            backend.register(target, &key)?;
        }
        if let Err(error) = backend.save(target, Some(&key)) {
            if changed {
                discard_candidate(backend, &key);
            }
            return Err(error);
        }
        if let Some(old) = status.active.as_deref().filter(|_| changed) {
            if let Err(error) = backend.unregister(old) {
                discard_candidate(backend, &key);
                backend.save(target, previous.as_deref())?;
                log::error!("Failed to unregister {target:?} shortcut {old}: {error}");
                return Err("无法卸载原快捷键，请重试。".into());
            }
        }
        status.active = Some(key.clone());
        status.unavailable.clear();
        Ok(key)
    }
}

fn discard_candidate(backend: &impl ShortcutBackend, key: &str) {
    if let Err(error) = backend.unregister(key) {
        log::error!("Failed to discard inactive shortcut {key}: {error}");
    }
}

pub(crate) fn update_registration(
    app: &AppHandle,
    shortcut_state: &LaunchpadShortcutState,
    target: Target,
    shortcut: &str,
) -> Result<String, String> {
    let mut bindings = shortcut_state.lock();
    let recovering = target == Target::Launchpad && !bindings.launchpad.unavailable.is_empty();
    let normalized = bindings.update(app, target, shortcut)?;
    drop(bindings);
    if recovering {
        let _ = app.emit_to("main", "desktopgo:launchpad-shortcut-restored", ());
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests;
