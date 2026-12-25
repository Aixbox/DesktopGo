use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::config::PluginConfig;
#[cfg(not(debug_assertions))]
use tauri::Manager;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_store::StoreExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

const UPDATE_TIMEOUT_SECONDS: u64 = 30;
pub const UPDATE_PROGRESS_EVENT: &str = "desktopgo://updater-progress";
/// 启动自动检查发现新版本时发给前端的事件名（仅发布构建启用自动检查）。
#[cfg(not(debug_assertions))]
pub const UPDATE_AVAILABLE_EVENT: &str = "desktopgo://update-available";
#[cfg(not(debug_assertions))]
const AUTO_CHECK_DELAY_MS: u64 = 15_000;

const BUILD_UPDATER_TARGET: Option<&str> = option_env!("DESKTOPGO_UPDATER_TARGET");
const PENDING_UPDATE_STORE_KEY: &str = "pending-update";

static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
#[cfg(not(debug_assertions))]
static AUTO_CHECK_SCHEDULED: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Candidate<Update>>>);

// Even two checks for the same version may refer to different packages.
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateIdentity {
    version: String,
    candidate_id: uuid::Uuid,
}

struct Candidate<T> {
    identity: UpdateIdentity,
    package: T,
}

impl<T> Candidate<T> {
    fn new(version: impl Into<String>, package: T) -> Self {
        Self {
            identity: UpdateIdentity {
                version: version.into(),
                candidate_id: uuid::Uuid::new_v4(),
            },
            package,
        }
    }
}

struct InstallGuard<'a>(&'a AtomicBool);

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn claim_update<'a, T>(
    pending: &Mutex<Option<Candidate<T>>>,
    busy: &'a AtomicBool,
    expected: Option<&UpdateIdentity>,
) -> Result<(InstallGuard<'a>, T), String> {
    busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "更新安装已在进行中，请稍候。".to_string())?;
    let guard = InstallGuard(busy);
    let mut slot = pending
        .lock()
        .map_err(|_| "无法读取待安装更新状态".to_string())?;
    if expected.is_some() && slot.as_ref().map(|item| &item.identity) != expected {
        return Err("update-candidate-changed".into());
    }
    let candidate = slot
        .take()
        .ok_or_else(|| "没有待安装的更新，请先执行“检查更新”。".to_string())?;
    Ok((guard, candidate.package))
}

/// 持久化的更新元数据（不含 Update 对象，因为它不可序列化）
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PersistedUpdateMetadata {
    version: String,
    current_version: String,
    target: String,
    body: Option<String>,
    date: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterConfigurationStatus {
    pub configured: bool,
    pub current_version: String,
    pub target: String,
    pub endpoints: Vec<String>,
    pub message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    pub version: String,
    pub current_version: String,
    pub target: String,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub configured: bool,
    pub available: bool,
    pub current_version: String,
    pub target: String,
    pub endpoints: Vec<String>,
    pub update: Option<UpdateMetadata>,
    pub candidate: Option<UpdateIdentity>,
    pub message: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum UpdateProgressEvent {
    Started {
        content_length: Option<u64>,
    },
    Progress {
        chunk_length: u64,
        downloaded_length: u64,
        content_length: Option<u64>,
    },
    Installing,
    Finished,
    BeforeExit,
    Error {
        message: String,
    },
}

struct UpdaterBuildConfig {
    pubkey: String,
    endpoints: Vec<String>,
    target: Option<String>,
}

pub fn get_updater_configuration_status(app_handle: AppHandle) -> UpdaterConfigurationStatus {
    let current_version = app_handle.package_info().version.to_string();
    let target = resolved_target();

    match resolve_updater_config(&app_handle) {
        Ok(config) => match parse_endpoint_urls(&config.endpoints) {
            Ok(_) => UpdaterConfigurationStatus {
                configured: true,
                current_version,
                target,
                endpoints: config.endpoints,
                message: Some("已检测到更新配置，可以直接检查更新。".into()),
            },
            Err(message) => UpdaterConfigurationStatus {
                configured: false,
                current_version,
                target,
                endpoints: config.endpoints,
                message: Some(message),
            },
        },
        Err(message) => UpdaterConfigurationStatus {
            configured: false,
            current_version,
            target,
            endpoints: Vec::new(),
            message: Some(message),
        },
    }
}

/// 检查是否有持久化的更新信息（供前端启动时查询）
pub fn check_persisted_update(app_handle: &AppHandle) -> bool {
    if let Some(persisted) = load_persisted_update_metadata(app_handle) {
        let current_version = app_handle.package_info().version.to_string();
        // 只有当持久化的更新版本比当前版本新时才返回 true
        persisted.version != current_version && persisted.current_version == current_version
    } else {
        false
    }
}

/// 启动后延迟自动检查一次更新：只提示、不自动下载，但会写入
/// [`PendingUpdate`] 状态并持久化以便设置页直接展示更新信息（用户点击"去更新"后无需再次检查）。
/// 启动时优先加载已持久化的更新信息并发送通知，然后再执行真正的网络检查。
/// 仅发布构建启用；调试构建由设置页手动检查覆盖。
#[cfg(not(debug_assertions))]
pub(crate) fn schedule_startup_update_check(app_handle: AppHandle) {
    if AUTO_CHECK_SCHEDULED.swap(true, Ordering::SeqCst) {
        return;
    }

    // 先加载持久化的更新信息（如果有）
    if let Some(persisted) = load_persisted_update_metadata(&app_handle) {
        let current_version = app_handle.package_info().version.to_string();

        // 只有当持久化的更新版本比当前版本新时才显示
        if persisted.version != current_version && persisted.current_version == current_version {
            log::info!("Found persisted update info for v{}", persisted.version);
            let _ = app_handle.emit(
                UPDATE_AVAILABLE_EVENT,
                serde_json::json!({ "version": &persisted.version, "body": &persisted.body }),
            );
        } else {
            // 版本不匹配说明已经更新过了，清除旧数据
            clear_update_metadata(&app_handle);
        }
    }

    // 然后执行真正的网络检查
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(AUTO_CHECK_DELAY_MS));
        match tauri::async_runtime::block_on(check_for_available_update(&app_handle)) {
            Ok(Some(update)) => {
                let version = update.version.clone();
                let body = update.body.clone();

                // 持久化更新信息
                save_update_metadata(&app_handle, &update);

                // 写入 PendingUpdate 状态,让设置页可以直接读取
                if let Some(pending_update) = app_handle.try_state::<PendingUpdate>() {
                    if let Ok(mut guard) = pending_update.0.lock() {
                        *guard = Some(Candidate::new(&version, update));
                    }
                }

                let _ = app_handle.emit(
                    UPDATE_AVAILABLE_EVENT,
                    serde_json::json!({ "version": version, "body": body }),
                );
            }
            Ok(None) => {
                // 没有更新时清除旧的持久化数据
                clear_update_metadata(&app_handle);
            }
            Err(error) => log::error!("Startup update check failed: {error}"),
        }
    });
}

/// 调试构建不自动检查：开发环境依赖本地配置，检查只会产生噪音。
#[cfg(debug_assertions)]
pub(crate) fn schedule_startup_update_check(_app_handle: AppHandle) {}

#[cfg(not(debug_assertions))]
async fn check_for_available_update(
    app_handle: &AppHandle,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    if resolve_updater_config(app_handle).is_err() {
        return Ok(None);
    }
    let update = build_updater(app_handle)?
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?;
    Ok(update)
}

pub async fn check_for_app_update(
    app_handle: AppHandle,
    pending_update: State<'_, PendingUpdate>,
) -> Result<UpdateCheckResult, String> {
    let status = get_updater_configuration_status(app_handle.clone());
    if !status.configured {
        *pending_update
            .0
            .lock()
            .map_err(|_| "无法读取待安装更新状态".to_string())? = None;
        clear_update_metadata(&app_handle);
        return Ok(UpdateCheckResult {
            configured: false,
            available: false,
            current_version: status.current_version,
            target: status.target,
            endpoints: status.endpoints,
            update: None,
            candidate: None,
            message: status.message,
        });
    }

    let update = build_updater(&app_handle)?
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?;

    let metadata = update.as_ref().map(|update| UpdateMetadata {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        target: update.target.clone(),
        body: update.body.clone(),
        date: update.date.map(|date| date.to_string()),
    });
    let has_update = metadata.is_some();

    // 持久化更新信息
    if let Some(update) = &update {
        save_update_metadata(&app_handle, update);
    } else {
        clear_update_metadata(&app_handle);
    }

    let entry = update.map(|update| Candidate::new(update.version.clone(), update));
    let candidate = entry.as_ref().map(|item| item.identity.clone());
    *pending_update
        .0
        .lock()
        .map_err(|_| "无法写入待安装更新状态".to_string())? = entry;

    Ok(UpdateCheckResult {
        configured: true,
        available: has_update,
        current_version: status.current_version,
        target: status.target,
        endpoints: status.endpoints,
        update: metadata,
        candidate,
        message: if has_update {
            Some("检测到可用更新。".into())
        } else {
            Some("当前已是最新版本。".into())
        },
    })
}

pub async fn install_app_update(
    app_handle: AppHandle,
    pending_update: State<'_, PendingUpdate>,
    expected: Option<UpdateIdentity>,
) -> Result<(), String> {
    let (_guard, update) =
        claim_update(&pending_update.0, &INSTALL_IN_PROGRESS, expected.as_ref())?;

    let app_handle_started = app_handle.clone();
    let app_handle_installing = app_handle.clone();
    let app_handle_error = app_handle.clone();
    let emitted_started = AtomicBool::new(false);
    let downloaded_length = AtomicU64::new(0);

    let install_result = update
        .download_and_install(
            move |chunk_length, content_length| {
                let chunk_length = chunk_length as u64;
                let next_downloaded_length =
                    downloaded_length.fetch_add(chunk_length, Ordering::Relaxed) + chunk_length;

                if !emitted_started.swap(true, Ordering::Relaxed) {
                    let _ = app_handle_started.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateProgressEvent::Started { content_length },
                    );
                }

                let _ = app_handle_started.emit(
                    UPDATE_PROGRESS_EVENT,
                    UpdateProgressEvent::Progress {
                        chunk_length,
                        downloaded_length: next_downloaded_length,
                        content_length,
                    },
                );
            },
            move || {
                let _ = app_handle_installing
                    .emit(UPDATE_PROGRESS_EVENT, UpdateProgressEvent::Installing);
            },
        )
        .await;

    match install_result {
        Ok(_) => {
            // 安装成功后清除持久化的更新信息
            clear_update_metadata(&app_handle);
            let _ = app_handle.emit(UPDATE_PROGRESS_EVENT, UpdateProgressEvent::Finished);
            Ok(())
        }
        Err(error) => {
            let message = format!("下载安装更新失败：{error}");
            let _ = app_handle_error.emit(
                UPDATE_PROGRESS_EVENT,
                UpdateProgressEvent::Error {
                    message: message.clone(),
                },
            );
            Err(message)
        }
    }
}

/// 保存更新元数据到持久化存储
fn save_update_metadata(app: &AppHandle, update: &Update) {
    let metadata = PersistedUpdateMetadata {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        target: update.target.clone(),
        body: update.body.clone(),
        date: update.date.map(|d| d.to_string()),
    };

    let path = std::path::PathBuf::from(".update-state.json");
    if let Ok(store) = app.store(path) {
        store.set(
            PENDING_UPDATE_STORE_KEY,
            serde_json::to_value(&metadata).ok(),
        );
        let _ = store.save();
    }
}

/// 清除持久化的更新元数据
fn clear_update_metadata(app: &AppHandle) {
    let path = std::path::PathBuf::from(".update-state.json");
    if let Ok(store) = app.store(path) {
        let _ = store.delete(PENDING_UPDATE_STORE_KEY);
        let _ = store.save();
    }
}

/// 从持久化存储加载更新元数据
fn load_persisted_update_metadata(app: &AppHandle) -> Option<PersistedUpdateMetadata> {
    let path = std::path::PathBuf::from(".update-state.json");
    let store = app.store(path).ok()?;
    let value = store.get(PENDING_UPDATE_STORE_KEY)?;
    serde_json::from_value(value.clone()).ok()
}

fn build_updater(app_handle: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let config = resolve_updater_config(app_handle)?;
    let endpoints = parse_endpoint_urls(&config.endpoints)?;
    let before_exit_handle = app_handle.clone();

    let mut builder = app_handle
        .updater_builder()
        .endpoints(endpoints)
        .map_err(|e| format!("更新地址格式无效：{e}"))?
        .timeout(Duration::from_secs(UPDATE_TIMEOUT_SECONDS))
        .pubkey(config.pubkey)
        .on_before_exit(move || {
            let _ = before_exit_handle.emit(UPDATE_PROGRESS_EVENT, UpdateProgressEvent::BeforeExit);
        });

    if let Some(target) = config.target {
        builder = builder.target(target);
    }

    builder
        .build()
        .map_err(|e| format!("更新器初始化失败：{e}"))
}

fn resolve_updater_config(app_handle: &AppHandle) -> Result<UpdaterBuildConfig, String> {
    let plugins = &app_handle.config().plugins;
    let raw_config = read_updater_plugin_config(plugins)?;
    let parsed_config = serde_json::from_value::<tauri_plugin_updater::Config>(raw_config)
        .map_err(|error| format!("`src-tauri/tauri.conf.json` 中 updater 配置无效：{error}"))?;

    if parsed_config.pubkey.trim().is_empty() {
        return Err(
            "更新未配置。请在 `src-tauri/tauri.conf.json` 中设置 `plugins.updater.pubkey`。".into(),
        );
    }

    if parsed_config.endpoints.is_empty() {
        return Err(
            "更新未配置。请在 `src-tauri/tauri.conf.json` 中设置 `plugins.updater.endpoints`。"
                .into(),
        );
    }

    Ok(UpdaterBuildConfig {
        pubkey: parsed_config.pubkey,
        endpoints: parsed_config
            .endpoints
            .iter()
            .map(|endpoint| endpoint.as_str().to_string())
            .collect(),
        target: read_build_value(BUILD_UPDATER_TARGET),
    })
}

fn resolved_target() -> String {
    read_build_value(BUILD_UPDATER_TARGET)
        .or_else(tauri_plugin_updater::target)
        .unwrap_or_else(|| "unknown".into())
}

fn read_build_value(raw: Option<&str>) -> Option<String> {
    let value = raw
        .map(|value| value.replace("\\n", "\n").trim().to_string())
        .filter(|value| !value.is_empty())?;
    Some(value)
}

fn read_updater_plugin_config(plugins: &PluginConfig) -> Result<serde_json::Value, String> {
    plugins.0.get("updater").cloned().ok_or_else(|| {
        "更新未配置。请在 `src-tauri/tauri.conf.json` 中设置 `plugins.updater`。".into()
    })
}

fn parse_endpoint_urls(endpoints: &[String]) -> Result<Vec<Url>, String> {
    endpoints
        .iter()
        .map(|endpoint| {
            Url::parse(endpoint).map_err(|error| format!("更新地址 `{endpoint}` 无法解析：{error}"))
        })
        .collect()
}

#[cfg(test)]
mod candidate_tests {
    use super::*;

    #[test]
    fn concurrent_replacement_even_at_same_version_preserves_new_candidate() {
        let busy = AtomicBool::new(false);
        let first = Candidate::new("1.1.0", "old");
        let approved = first.identity.clone();
        let pending = Mutex::new(Some(first));
        std::thread::scope(|scope| {
            scope.spawn(|| *pending.lock().unwrap() = Some(Candidate::new("1.1.0", "new")));
        });
        assert!(claim_update(&pending, &busy, Some(&approved)).is_err());
        assert!(!busy.load(Ordering::SeqCst));
        let current = pending.lock().unwrap().as_ref().unwrap().identity.clone();
        let wrong_version = UpdateIdentity {
            version: "1.2.0".into(),
            ..current.clone()
        };
        assert!(claim_update(&pending, &busy, Some(&wrong_version)).is_err());
        let (guard, package) = claim_update(&pending, &busy, Some(&current)).unwrap();
        assert_eq!(package, "new");
        assert!(busy.load(Ordering::SeqCst));
        assert!(claim_update(&pending, &busy, None).is_err());
        assert!(busy.load(Ordering::SeqCst));
        drop(guard);
        assert!(!busy.load(Ordering::SeqCst));
    }

    #[test]
    fn empty_slot_and_failed_installation_release_busy_flag_for_legacy_ui() {
        let busy = AtomicBool::new(false);
        let pending = Mutex::new(None);
        let candidate = Candidate::new("1.1.0", "package");
        assert!(claim_update(&pending, &busy, Some(&candidate.identity)).is_err());
        assert!(claim_update(&pending, &busy, None).is_err());
        assert!(!busy.load(Ordering::SeqCst));
        *pending.lock().unwrap() = Some(candidate);
        let fail = || -> Result<(), String> {
            let (_guard, _) = claim_update(&pending, &busy, None)?;
            Err("installation failed".into())
        };
        assert_eq!(fail().unwrap_err(), "installation failed");
        assert!(!busy.load(Ordering::SeqCst));
    }
}
