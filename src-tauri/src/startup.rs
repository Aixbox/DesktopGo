use crate::backup::Notice;
use tauri::{AppHandle, Manager};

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

#[derive(Debug, PartialEq)]
enum StartupTarget {
    Restore(Notice),
    Launchpad,
    Warm,
}

fn startup_target(
    notice: Option<Notice>,
    hidden: bool,
    shortcut_unavailable: bool,
) -> StartupTarget {
    if let Some(notice) = notice {
        StartupTarget::Restore(notice)
    } else if should_show_on_launch(hidden, shortcut_unavailable) {
        StartupTarget::Launchpad
    } else {
        StartupTarget::Warm
    }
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
    let notice = crate::backup::notice(app);
    match startup_target(notice, hidden, shortcut.needs_attention()) {
        // Never queue a launchpad activation (including its focus retries) or
        // another WebView build while the result panel is being created.
        StartupTarget::Restore(notice) => show_restore_result(app, notice),
        StartupTarget::Launchpad => crate::window::request_main_window_show(app),
        StartupTarget::Warm => crate::window::warm_main_window(app),
    }
}

// Like the settings IPC, build on a worker and activate on the window thread.
// returnToMain reveals the launchpad only after the user dismisses the result.
async fn open_restore_panel(app: &AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::window::create_settings_window(&handle, true, Some("backup"))
    })
    .await
    .map_err(|error| error.to_string())??;
    let handle = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(crate::window::show_settings_window(&handle));
    })
    .map_err(|error| error.to_string())?;
    rx.await.map_err(|error| error.to_string())?
}

fn fallback_message(notice: &Notice) -> String {
    let status = if notice.success {
        "数据已恢复。 / Data restored."
    } else {
        "恢复未完成，已保留原数据。 / Restore failed. Your previous data was preserved."
    };
    format!(
        "{status}\n恢复前的加密安全副本 / Encrypted pre-restore backup:\n{}",
        notice.safety
    )
}

fn show_restore_result(app: &AppHandle, notice: Notice) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_restore_panel(&app).await {
            log::warn!("Could not open the restore result panel: {error}");
            app.dialog()
                .message(fallback_message(&notice))
                .title("DesktopGo")
                .kind(if notice.success {
                    MessageDialogKind::Info
                } else {
                    MessageDialogKind::Error
                })
                .show(move |_| crate::window::request_main_window_show(&app));
        } else {
            // Settings is now in front. Only warm the hidden WebView, without
            // queuing pending_show or a foreground retry. This also keeps the
            // process alive when the last visible settings window is closed.
            crate::window::warm_main_window(&app);
        }
    });
}

#[cfg(all(windows, not(debug_assertions)))]
fn read_legacy_preference(app: &tauri::AppHandle) -> Option<bool> {
    storage_profile::settings_store(app)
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
    let store = storage_profile::settings_store(app)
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
    use super::{fallback_message, is_hidden_launch_args, startup_target, Notice, StartupTarget};

    #[test]
    fn only_restore_results_take_over_startup_including_hidden_launches() {
        for hidden in [false, true] {
            for unavailable in [false, true] {
                let normal = if hidden && !unavailable {
                    StartupTarget::Warm
                } else {
                    StartupTarget::Launchpad
                };
                assert_eq!(startup_target(None, hidden, unavailable), normal);
                for success in [true, false] {
                    let notice = Notice {
                        success,
                        safety: r"D:\测试\安全副本.dgobak".into(),
                        error: None,
                    };
                    let message = fallback_message(&notice);
                    assert!(message.contains(&notice.safety));
                    assert!(message.contains(if success {
                        "数据已恢复"
                    } else {
                        "已保留原数据"
                    }));
                    assert_eq!(
                        startup_target(Some(notice.clone()), hidden, unavailable),
                        StartupTarget::Restore(notice)
                    );
                }
            }
        }
    }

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
