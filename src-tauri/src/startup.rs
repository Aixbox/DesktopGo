use tauri::Manager;
#[cfg(not(all(windows, debug_assertions)))]
use tauri_plugin_store::StoreExt;

#[cfg(not(all(windows, debug_assertions)))]
use crate::storage_profile;

#[cfg(not(all(windows, debug_assertions)))]
const LAUNCH_ON_STARTUP_SETTING_KEY: &str = "launchOnStartup";
/// 登录自启与手动启动共用一个程序，由此参数区分是否显示启动台。
pub(crate) const HIDDEN_LAUNCH_FLAG: &str = "--hidden";

pub(crate) fn is_hidden_launch_args(args: &[String]) -> bool {
    args.iter().any(|arg| arg == HIDDEN_LAUNCH_FLAG)
}

pub(crate) fn should_show_on_launch(hidden: bool, shortcut_unavailable: bool) -> bool {
    !hidden || shortcut_unavailable
}

pub(crate) fn on_event_loop_ready(app: &tauri::AppHandle) {
    log::info!("Startup event loop ready");
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        initialize_launch_on_startup(&handle);
        crate::updater::schedule_startup_update_check(handle);
    });

    let hidden = is_hidden_launch_args(&std::env::args().skip(1).collect::<Vec<_>>());
    let shortcut = app.state::<crate::launchpad_shortcut::LaunchpadShortcutState>();
    if should_show_on_launch(hidden, shortcut.needs_attention()) {
        crate::window::request_main_window_show(app);
    } else {
        crate::window::warm_main_window(app);
    }
}

#[cfg(all(windows, not(debug_assertions)))]
fn read_legacy_preference(app: &tauri::AppHandle) -> Option<bool> {
    app.store(storage_profile::settings_store_path())
        .ok()?
        .get(LAUNCH_ON_STARTUP_SETTING_KEY)?
        .as_bool()
}

fn initialize_launch_on_startup(_app: &tauri::AppHandle) {
    #[cfg(windows)]
    let product = &_app.package_info().name;
    #[cfg(all(windows, not(debug_assertions)))]
    if let Err(error) =
        crate::autostart::migrate_legacy_opt_out(product, || read_legacy_preference(_app))
    {
        log::warn!("Failed to migrate launch-on-startup preference: {error}");
    }
    #[cfg(all(windows, debug_assertions))]
    if let Err(error) = crate::autostart::remove_debug_registration(product) {
        log::warn!("Failed to remove debug launch-on-startup registration: {error}");
    }
}

#[cfg(not(all(windows, debug_assertions)))]
fn cache_preference(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let store = app
        .store(storage_profile::settings_store_path())
        .map_err(|error| format!("无法打开本地设置存储：{error}"))?;
    store.set(LAUNCH_ON_STARTUP_SETTING_KEY, enabled);
    store
        .save()
        .map_err(|error| format!("无法保存开机自启设置：{error}"))
}

pub(crate) fn read_launch_on_startup_enabled(_app: &tauri::AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    return crate::autostart::is_enabled(&_app.package_info().name);
    #[cfg(not(windows))]
    Ok(false)
}

pub(crate) fn set_launch_on_startup_enabled(
    app: &tauri::AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    #[cfg(all(windows, debug_assertions))]
    {
        let _ = (app, enabled);
        Err("调试构建不支持开机自启，请使用安装版或发布版 DesktopGo。".into())
    }
    #[cfg(not(all(windows, debug_assertions)))]
    {
        #[cfg(windows)]
        crate::autostart::set_enabled(&app.package_info().name, enabled)?;
        if let Err(error) = cache_preference(app, enabled) {
            log::warn!("Failed to cache launch-on-startup preference: {error}");
        }
        #[cfg(windows)]
        if enabled && !read_launch_on_startup_enabled(app)? {
            return Err("Windows 已禁用 DesktopGo 自启，请在 Windows 的“启动应用”中启用。".into());
        }
        Ok(enabled)
    }
}

#[cfg(test)]
mod tests {
    use super::is_hidden_launch_args;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn hidden_flag_is_detected_among_other_arguments() {
        assert!(is_hidden_launch_args(&args(&["--hidden"])));
        assert!(is_hidden_launch_args(&args(&["--other", "--hidden"])));
    }

    #[test]
    fn manual_launch_has_no_hidden_flag() {
        assert!(!is_hidden_launch_args(&args(&[])));
        assert!(!is_hidden_launch_args(&args(&["--other"])));
    }

    #[test]
    fn similar_flags_do_not_match() {
        assert!(!is_hidden_launch_args(&args(&["--hidden=true"])));
        assert!(!is_hidden_launch_args(&args(&["-hidden"])));
        assert!(!is_hidden_launch_args(&args(&["--Hidden"])));
    }
}
