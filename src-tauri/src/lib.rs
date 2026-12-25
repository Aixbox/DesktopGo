mod agent;
mod ai;
mod app_state;
#[cfg(windows)]
mod autostart;
mod backup;
mod cli;
mod commands;
mod console_exit;
mod desktop_tile;
mod edition;
mod everything;
#[cfg(windows)]
mod file_dialog_search;
#[cfg(windows)]
mod foreground_app;
mod hidden_icons;
mod icons;
mod imported_files;
mod launcher_catalog;
mod launchpad_shortcut;
mod layout_bridge;
mod layout_db;
mod layout_telemetry;
mod layout_versions;
mod native_icon;
mod poll;
#[cfg(windows)]
mod process_snapshot;
#[cfg(windows)]
mod running_app;
#[cfg(windows)]
mod running_app_status;
mod search_preview;
mod shell_context_menu;
mod shortcut_target;
mod startup;
mod storage_profile;
mod tray;
mod tray_icon;
#[cfg(windows)]
mod tray_icon_click;
mod updater;
mod window;
mod window_geometry;
mod window_icon;
mod window_style;
#[cfg(windows)]
mod windows_drag_drop;
#[cfg(windows)]
mod windows_drag_out;
#[cfg(windows)]
mod windows_file_clipboard;
mod windows_file_name;

use ai::{ai_cancel, get_builtin_icon_categories};
use commands::{
    activate_main_window, activate_settings_window, activate_window, apply_window_style,
    center_desktop_tile, check_for_app_update, check_persisted_update, clear_background_original,
    close_settings_window, create_icon_entry, create_new_file, create_settings_window,
    delete_icons, delete_layout_version, extract_website_icon, fetch_wallpaper_feed,
    fetch_wallpaper_image, get_complete_search_snapshot, get_custom_icon_source,
    get_default_imported_files_directory, get_default_launcher_folders, get_desktop_tile_enabled,
    get_drag_preview_icon, get_icon_edit_source, get_icon_manager_items, get_icons,
    get_imported_files_directory, get_launch_on_startup_enabled, get_launcher_catalog,
    get_launchpad_shortcut_status, get_layout_payload, get_layout_payloads, get_layout_version,
    get_main_window_always_on_top_enabled, get_running_app_states, get_search_preview,
    get_search_result_icons, get_search_runtime_status, get_updater_configuration_status,
    hide_icons, import_app_entries, import_dropped_paths, install_app_update,
    is_file_dialog_search_supported, launch_app, list_layout_versions, load_background_original,
    notify_main_window_ready, open_wallpaper_viewer, optimize_icon_image, record_search_result_run,
    rename_icon_entry, rename_layout_version, review_dropped_file_move, save_background_original,
    save_layout_version, scan_installed_apps, scan_invalid_icons, search_files,
    set_desktop_tile_enabled, set_file_dialog_search_enabled, set_imported_files_directory,
    set_layout_payload, set_layout_payloads, set_main_window_always_on_top_enabled,
    set_main_window_position, set_window_mode, show_shell_context_menu, start_main_window_drag,
    start_search_runtime, sync_window_persistent_state, take_launchpad_shortcut_notice,
    toggle_window, unhide_icons, update_icon_entry, update_launch_on_startup_enabled,
    update_launchpad_shortcut,
};
use layout_telemetry::{
    clear_layout_performance, get_layout_performance_summary, record_layout_performance_samples,
};
use std::sync::atomic::Ordering;
use tauri::{Manager, RunEvent};

pub(crate) use app_state::{
    DisplayLayout, MainWindowState, WindowPersistentChangedPayload,
    SETTINGS_RETURNED_TO_MAIN_EVENT, WINDOW_PERSISTENT_CHANGED_EVENT,
};
pub(crate) use startup::{read_launch_on_startup_enabled, set_launch_on_startup_enabled};
pub(crate) use tray::TrayState;
pub(crate) use window::{
    hide_main_window, request_main_window_show, show_main_window, show_settings_window,
};
pub(crate) use window_style::{
    apply_main_window_runtime_mode, apply_main_window_style,
    main_window_manual_always_on_top_enabled, main_window_should_recreate_for_surface_mode,
    set_main_window_manual_always_on_top_enabled, set_main_window_persistent_enabled,
};

fn setup_app(app: &mut tauri::App, storage_id: &str) -> Result<(), Box<dyn std::error::Error>> {
    log::info!(
        "{} v{} starting (pid {})",
        app.package_info().name,
        app.package_info().version,
        std::process::id()
    );

    // 诊断构建：注册全局热键打开 WebView Inspector（应用自定义右键菜单拦截了默认入口）。
    #[cfg(feature = "devtools")]
    register_devtools_hotkey(app.handle());

    storage_profile::initialize(app.handle(), storage_id)?;
    backup::initialize(app.handle())
        .map_err(|_| "DesktopGo restore recovery failed; restart to retry")?;
    launchpad_shortcut::initialize(app.handle());
    tray::initialize_language(app.handle());
    #[cfg(windows)]
    {
        let enabled = storage_profile::settings_store(app.handle())
            .ok()
            .and_then(|store| store.get("fileDialogSearchEnabled"))
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        file_dialog_search::set_enabled(enabled);
        file_dialog_search::install(app.handle());
    }
    #[cfg(windows)]
    running_app_status::install(app.handle());

    let main_window_state = app.state::<MainWindowState>();
    main_window_state.window_persistent_enabled.store(
        window_style::read_saved_window_persistent_enabled(app.handle()),
        Ordering::SeqCst,
    );

    tray::install(app)?;
    console_exit::install(app.handle());
    #[cfg(windows)]
    cli::start(app.handle());
    Ok(())
}

/// 注册全局共享状态。从 build_app 拆出：invoke_handler 命令列表天然偏长，
/// 再叠 manage 链会顶过 clippy too_many_lines(80) 上限。
fn manage_shared_state(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .manage(updater::PendingUpdate::default())
        .manage(MainWindowState::default())
        .manage(window::search::SearchWindowState::default())
        .manage(hidden_icons::Access::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                hidden_icons::revoke(window.app_handle(), window.label());
                if window.label() == "settings" {
                    backup::release_preview(window.app_handle());
                }
            }
        })
        .manage(launchpad_shortcut::LaunchpadShortcutState::default())
        .manage(TrayState::default())
        .manage(ai::AiRunRegistry::default())
        .manage(cli::CliListener::default())
        .manage(layout_bridge::LayoutBridge::default())
}

/// 诊断日志：文件（应用日志目录）+ stdout，Info 级。
/// 文件位置：`%LOCALAPPDATA%\<identifier>\logs\`。
/// 前端 console 经 attachConsole 转发进同一份日志。
fn with_diagnostics_plugin(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.plugin(
        tauri_plugin_log::Builder::new()
            .targets([
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                    file_name: Some("desktopgo".into()),
                }),
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
            ])
            .level(log::LevelFilter::Info)
            .max_file_size(512_000)
            .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
            .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
            .build(),
    )
}

/// 诊断构建：注册打开 Inspector 的全局热键。F12 常被截图/输入法等软件的全局
/// 热键占用，注册失败会降级到备用键；热键不可用只记警告，绝不阻断应用启动。
#[cfg(feature = "devtools")]
fn register_devtools_hotkey(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};
    fn open_devtools(app_handle: &tauri::AppHandle, _shortcut: &Shortcut, event: ShortcutEvent) {
        if event.state != ShortcutState::Pressed {
            return;
        }
        if let Some(window) = app_handle.get_webview_window("main") {
            window.open_devtools();
            log::info!("devtools opened via global hotkey");
        }
    }
    let manager = app.global_shortcut();
    for accelerator in ["F12", "Ctrl+Shift+I"] {
        match manager.on_shortcut(accelerator, open_devtools) {
            Ok(()) => {
                log::info!("devtools global hotkey registered: {accelerator}");
                return;
            }
            Err(err) => log::warn!("devtools hotkey {accelerator} unavailable: {err}"),
        }
    }
    log::warn!("no devtools hotkey available; Inspector hotkey disabled in this build");
}

/// 注册核心插件：单实例、对话框、shell、快捷键、存储。
fn with_core_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args
                .get(1..)
                .is_some_and(|args| !startup::is_hidden_launch_args(args))
            {
                request_main_window_show(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::default().build())
}

/// 注册供前端调用的 Tauri 命令。
#[expect(
    clippy::too_many_lines,
    reason = "Tauri IPC 命令集中在同一个声明式注册表"
)]
fn with_invoke_handler(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.invoke_handler(tauri::generate_handler![
        backup::backup_create,
        backup::backup_preview,
        backup::backup_cancel,
        backup::backup_restore,
        backup::backup_notice,
        cli::cli_status,
        layout_bridge::complete_layout_request,
        layout_bridge::ai_layout_request,
        toggle_window,
        activate_main_window,
        activate_window,
        commands::create_ai_window,
        create_settings_window,
        activate_settings_window,
        get_icons,
        #[cfg(windows)]
        icons::automation::automation_icons,
        commands::get_icon_count,
        commands::drag_out_icon,
        commands::icon_drag_out_threshold,
        commands::register_icon_drag_out_watch,
        commands::cancel_icon_drag_out_watch,
        get_icon_manager_items,
        get_icon_edit_source,
        get_running_app_states,
        launch_app,
        show_shell_context_menu,
        commands::icon_file_action,
        commands::paste_icon_files,
        set_window_mode,
        import_dropped_paths,
        create_icon_entry,
        import_app_entries,
        scan_installed_apps,
        create_new_file,
        #[cfg(windows)]
        icons::operation_log::list_operation_log,
        #[cfg(windows)]
        icons::operation_log::clear_operation_log,
        get_imported_files_directory,
        get_default_imported_files_directory,
        set_imported_files_directory,
        review_dropped_file_move,
        update_icon_entry,
        rename_icon_entry,
        extract_website_icon,
        hidden_icons::hidden_password_configured,
        hidden_icons::set_hidden_password,
        hidden_icons::unlock_hidden_icons,
        hidden_icons::lock_hidden_icons,
        hide_icons,
        unhide_icons,
        delete_icons,
        scan_invalid_icons,
        get_layout_payload,
        get_layout_payloads,
        get_layout_performance_summary,
        set_layout_payload,
        set_layout_payloads,
        record_layout_performance_samples,
        clear_layout_performance,
        list_layout_versions,
        get_layout_version,
        save_layout_version,
        rename_layout_version,
        delete_layout_version,
        start_search_runtime,
        get_search_runtime_status,
        get_launcher_catalog,
        get_default_launcher_folders,
        search_files,
        commands::search_local_page,
        commands::open_local_result,
        commands::commit_search_preferences,
        get_complete_search_snapshot,
        get_search_result_icons,
        get_search_preview,
        record_search_result_run,
        #[cfg(windows)]
        commands::main_picker::pick_main_path,
        #[cfg(windows)]
        file_dialog_search::navigate_file_dialog_directory,
        #[cfg(windows)]
        file_dialog_search::get_file_dialog_search_session,
        #[cfg(windows)]
        file_dialog_search::set_file_dialog_search_expanded,
        notify_main_window_ready,
        apply_window_style,
        get_main_window_always_on_top_enabled,
        set_main_window_always_on_top_enabled,
        set_desktop_tile_enabled,
        get_desktop_tile_enabled,
        center_desktop_tile,
        set_main_window_position,
        start_main_window_drag,
        get_updater_configuration_status,
        check_persisted_update,
        check_for_app_update,
        install_app_update,
        get_drag_preview_icon,
        get_custom_icon_source,
        optimize_icon_image,
        launchpad_shortcut::pair::get_shortcut_pair,
        launchpad_shortcut::pair::replace_shortcut_pair,
        commands::get_file_dialog_search_enabled,
        commands::get_window_persistent_enabled,
        commands::get_live_window_mode,
        commands::get_drag_out_hide_policy,
        get_launchpad_shortcut_status,
        commands::get_search_shortcut_status,
        take_launchpad_shortcut_notice,
        window::search::take_search_window_request,
        window::search::show_search_window,
        window::search::hide_search_window,
        window::search::check_search_window_focus,
        window::search::set_search_window_expanded,
        update_launchpad_shortcut,
        commands::update_search_shortcut,
        #[cfg(windows)]
        launchpad_shortcut::double_ctrl::set_shortcut_recording,
        set_file_dialog_search_enabled,
        is_file_dialog_search_supported,
        close_settings_window,
        sync_window_persistent_state,
        commands::get_launch_on_startup_access,
        get_launch_on_startup_enabled,
        update_launch_on_startup_enabled,
        ai::list_ai_models,
        ai::pi_stream,
        agent::ai_preferences,
        agent::memory::ai_memory,
        agent::ai_record_draft,
        agent::web::ai_web_status,
        agent::web::ai_web_search,
        agent::web::ai_web_cancel,
        get_builtin_icon_categories,
        ai_cancel,
        agent::ai_organize_record_apply,
        fetch_wallpaper_feed,
        fetch_wallpaper_image,
        save_background_original,
        load_background_original,
        clear_background_original,
        open_wallpaper_viewer
    ])
}

/// 构建应用：插件注册、托盘/主窗口 setup 与全部命令的 invoke_handler。
/// 独立成函数以保持 `run()` 精简（clippy too_many_lines 上限 80 行）。
fn build_app() -> tauri::App {
    let builder = with_diagnostics_plugin(tauri::Builder::default());
    let builder = with_core_plugins(builder);
    let builder = manage_shared_state(builder);
    #[cfg(windows)]
    let builder =
        builder.register_asynchronous_uri_scheme_protocol("dgoicon", icons::preview_protocol);

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    // Keep the original data roots even when the dev instance has a separate ID.
    let mut context = tauri::generate_context!();
    let storage_id = context.config().identifier.clone();
    edition::configure_context(&mut context);
    with_invoke_handler(builder)
        .setup(move |app| setup_app(app, &storage_id))
        .build(context)
        .expect("error while building tauri application")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A menu helper must never initialize Tauri or contact the single-instance window.
    #[cfg(windows)]
    if shell_context_menu::run_helper() {
        return;
    }
    let app = build_app();

    app.run(|app_handle, event| match event {
        RunEvent::Ready => startup::on_event_loop_ready(app_handle),
        RunEvent::ExitRequested {
            code: None, api, ..
        } if app_handle
            .state::<MainWindowState>()
            .desktop_tile_transitioning
            .load(Ordering::SeqCst) =>
        {
            api.prevent_exit()
        }
        RunEvent::Exit => {
            #[cfg(windows)]
            {
                let _ = launchpad_shortcut::double_ctrl::stop();
                running_app_status::uninstall();
            }
            everything::shutdown_search_runtime(app_handle);
        }
        _ => {}
    });
}
