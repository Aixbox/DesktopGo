use serde::Serialize;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationValuePattern, TreeScope_Descendants,
    UIA_ButtonControlTypeId, UIA_ComboBoxControlTypeId, UIA_ControlTypePropertyId,
    UIA_EditControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{IsWindowEnabled, VK_RETURN};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsWindow, IsWindowVisible, SetWindowPos, SWP_NOACTIVATE,
    SWP_NOZORDER,
};
use windows_core::BSTR;

const COMPANION_LABEL: &str = "file-dialog-search";
const COMPANION_URL: &str = "index.html?page=file-dialog-search";
const POLL_INTERVAL_MS: u64 = 250;
const DIALOG_CLASS: &str = "#32770";
const DIALOG_LABEL_EVENT: &str = "desktopgo:file-dialog-session";
const DIALOG_FOCUS_RETRY_MS: u64 = 250;

static ENABLED: AtomicBool = AtomicBool::new(false);
static ACTIVE_SESSION: OnceLock<Mutex<Option<DialogSession>>> = OnceLock::new();

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogSession {
    pub hwnd: isize,
    pub process_id: u32,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DialogSnapshot {
    buttons: Vec<String>,
    has_shell_view: bool,
}

pub(crate) fn install(app: &tauri::AppHandle) {
    let handle = app.clone();
    std::thread::Builder::new()
        .name("file-dialog-search-watcher".to_string())
        .spawn(move || watcher_loop(handle))
        .expect("Failed to start standard file dialog watcher");
}

pub(crate) fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        set_active_session(None);
    }
}

fn set_active_session(session: Option<DialogSession>) {
    let active = ACTIVE_SESSION.get_or_init(|| Mutex::new(None));
    if let Ok(mut current) = active.lock() {
        *current = session;
    }
}

#[tauri::command]
pub(crate) fn get_file_dialog_search_session() -> Option<DialogSession> {
    if !ENABLED.load(Ordering::SeqCst) {
        return None;
    }
    ACTIVE_SESSION
        .get()
        .and_then(|session| session.lock().ok()?.clone())
        .filter(session_is_still_valid)
}

fn watcher_loop(app: tauri::AppHandle) {
    let mut active_session: Option<DialogSession> = None;
    let mut emitted_session: Option<DialogSession> = None;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(POLL_INTERVAL_MS));
        if !ENABLED.load(Ordering::SeqCst) {
            active_session = None;
            set_active_session(None);
            if emitted_session.is_some() {
                emitted_session = None;
                emit_session(&app, None);
            }
            continue;
        }

        let foreground = unsafe { GetForegroundWindow() };
        let companion = app
            .get_webview_window(COMPANION_LABEL)
            .and_then(|window| window.hwnd().ok())
            .is_some_and(|hwnd| hwnd == foreground);
        if let Some(session) = find_standard_dialog(foreground) {
            active_session = Some(session);
        } else if !companion || !active_session.as_ref().is_some_and(session_is_still_valid) {
            active_session = None;
        }
        let companion_missing =
            active_session.is_some() && app.get_webview_window(COMPANION_LABEL).is_none();
        if emitted_session != active_session || companion_missing {
            emitted_session = active_session.clone();
            set_active_session(active_session.clone());
            emit_session(&app, active_session.as_ref());
        }
        if let Some(session) = active_session.as_ref() {
            position_companion(&app, session.hwnd);
        }
    }
}

fn emit_session(app: &tauri::AppHandle, session: Option<&DialogSession>) {
    let next_session = session.cloned();
    let app_handle = app.clone();
    let scheduler = app.clone();
    let _ = scheduler.run_on_main_thread(move || {
        let active_matches = ACTIVE_SESSION
            .get()
            .and_then(|active| active.lock().ok())
            .is_some_and(|active| active.as_ref() == next_session.as_ref());
        if !active_matches {
            return;
        }
        if let Some(session) = next_session.as_ref() {
            let foreground = unsafe { GetForegroundWindow() };
            if foreground.0 as isize != session.hwnd || !session_is_still_valid(session) {
                return;
            }
            if app_handle.get_webview_window(COMPANION_LABEL).is_none() {
                let _ = tauri::WebviewWindowBuilder::new(
                    &app_handle,
                    COMPANION_LABEL,
                    tauri::WebviewUrl::App(COMPANION_URL.into()),
                )
                .title("DesktopGo 文件搜索")
                .inner_size(640.0, 420.0)
                .min_inner_size(480.0, 300.0)
                .decorations(false)
                .resizable(true)
                .skip_taskbar(true)
                .always_on_top(true)
                .focused(false)
                .visible(false)
                .build();
            }
            if let Some(window) = app_handle.get_webview_window(COMPANION_LABEL) {
                let new_window = window.is_visible().ok() != Some(true);
                position_companion(&app_handle, session.hwnd);
                let _ = window.emit(DIALOG_LABEL_EVENT, Some(session.clone()));
                let _ = crate::window::activate_webview_window(&window);
                if new_window {
                    let focus_window = window.clone();
                    let expected_session = session.clone();
                    let retry_app = app_handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(DIALOG_FOCUS_RETRY_MS));
                        let still_current = ACTIVE_SESSION
                            .get()
                            .and_then(|active| active.lock().ok())
                            .is_some_and(|active| active.as_ref() == Some(&expected_session));
                        if still_current
                            && session_is_still_valid(&expected_session)
                            && foreground_is_dialog_or_companion(&retry_app, &expected_session)
                        {
                            let _ = crate::window::activate_webview_window(&focus_window);
                        }
                    });
                }
            }
        } else if let Some(window) = app_handle.get_webview_window(COMPANION_LABEL) {
            let _ = window.emit(DIALOG_LABEL_EVENT, Option::<DialogSession>::None);
            let _ = window.hide();
        }
    });
}

fn position_companion(app: &tauri::AppHandle, dialog: isize) {
    let Some(window) = app.get_webview_window(COMPANION_LABEL) else {
        return;
    };
    let Ok(companion) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(dialog as *mut c_void);
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
        return;
    }
    let work_area = monitor_work_area(HWND(dialog as *mut c_void));
    let width = (rect.right - rect.left).clamp(480, 760);
    // Keep the companion compact enough to leave the dialog action row usable.
    let companion_height = 240;
    let margin = 8;
    let (x, y, width, height) = work_area
        .map(|work| {
            crate::window::resolve_companion_bounds(
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                work.0,
                work.1,
                work.2,
                work.3,
                width,
                companion_height,
                margin,
            )
        })
        .unwrap_or((rect.left, rect.bottom + margin, width, companion_height));
    unsafe {
        let _ = SetWindowPos(
            companion,
            None,
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
    let _ = window.show();
}

fn monitor_work_area(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return None;
    }
    Some((
        info.rcWork.left,
        info.rcWork.top,
        info.rcWork.right - info.rcWork.left,
        info.rcWork.bottom - info.rcWork.top,
    ))
}

fn find_standard_dialog(foreground: HWND) -> Option<DialogSession> {
    identify_dialog(foreground)
}

fn session_is_still_valid(session: &DialogSession) -> bool {
    let hwnd = HWND(session.hwnd as *mut c_void);
    identify_dialog(hwnd).is_some_and(|current| {
        current.hwnd == session.hwnd && current.process_id == session.process_id
    })
}

fn identify_dialog(foreground: HWND) -> Option<DialogSession> {
    if foreground.0.is_null() || !unsafe { IsWindow(Some(foreground)) }.as_bool() {
        return None;
    }
    let app_pid = std::process::id();
    let mut process_id = 0;
    unsafe {
        GetWindowThreadProcessId(foreground, Some(&mut process_id));
    }
    if process_id == 0 || process_id == app_pid {
        return None;
    }

    let mut class = [0u16; 128];
    let class_length = unsafe { GetClassNameW(foreground, &mut class) };
    let class_name = String::from_utf16_lossy(&class[..class_length.max(0) as usize]);
    let snapshot = inspect_dialog(foreground).ok()?;
    let kind = identify_standard_dialog(
        &class_name,
        unsafe { IsWindowVisible(foreground) }.as_bool(),
        unsafe { IsWindowEnabled(foreground) }.as_bool(),
        process_id,
        app_pid,
        snapshot.has_shell_view,
        &snapshot.buttons,
    )?;
    Some(DialogSession {
        hwnd: foreground.0 as isize,
        process_id,
        kind: kind.to_string(),
    })
}

unsafe extern "system" fn collect_child(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
    let candidates = unsafe { &mut *(lparam.0 as *mut Vec<HWND>) };
    candidates.push(hwnd);
    windows::core::BOOL(1)
}

fn inspect_dialog(hwnd: HWND) -> windows_core::Result<DialogSnapshot> {
    let mut buttons = inspect_dialog_buttons_with_automation(hwnd);
    let mut has_shell_view = false;
    let mut children = Vec::new();
    unsafe {
        let _ = EnumChildWindows(
            Some(hwnd),
            Some(collect_child),
            LPARAM((&mut children as *mut Vec<HWND>) as isize),
        );
    }
    for child in children {
        let mut class = [0u16; 128];
        let length = unsafe { GetClassNameW(child, &mut class) };
        let class_name = String::from_utf16_lossy(&class[..length.max(0) as usize]);
        if matches!(
            class_name.as_str(),
            "SHELLDLL_DefView" | "DUIViewWndClassName" | "DirectUIHWND"
        ) {
            has_shell_view = true;
        }
        if class_name != "Button" {
            continue;
        }
        // GetWindowTextW is not a reliable cross-process control text API. Keep
        // its value only as a fallback for same-process/test hosts.
        if buttons.is_empty() {
            let mut label = [0u16; 256];
            let length = unsafe { GetWindowTextW(child, &mut label) };
            let label = String::from_utf16_lossy(&label[..length.max(0) as usize]);
            if !label.trim().is_empty() {
                buttons.push(label);
            }
        }
    }
    Ok(DialogSnapshot {
        buttons,
        has_shell_view,
    })
}

fn inspect_dialog_buttons_with_automation(hwnd: HWND) -> Vec<String> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let condition = automation.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_ButtonControlTypeId.0),
        )?;
        let elements = root.FindAll(TreeScope_Descendants, &condition)?;
        let mut labels = Vec::new();
        for index in 0..elements.Length()? {
            let element = elements.GetElement(index)?;
            let name = element.CurrentName()?.to_string();
            if !name.trim().is_empty() {
                labels.push(name);
            }
        }
        Ok(labels)
    })
    .unwrap_or_default()
}

fn is_absolute_directory(path: &str) -> bool {
    path.starts_with("\\\\")
        || (path.len() >= 3 && path.as_bytes()[1] == b':' && path.as_bytes()[2] == b'\\')
}

fn identify_kind(buttons: &[String]) -> Option<&'static str> {
    let labels = buttons
        .iter()
        .map(|button| normalize_dialog_button_label(button))
        .collect::<Vec<_>>();
    if labels
        .iter()
        .any(|label| label == "save" || label == "保存")
    {
        Some("save")
    } else if labels
        .iter()
        .any(|label| label.contains("select folder") || label.contains("选择文件夹"))
    {
        Some("folder")
    } else if labels
        .iter()
        .any(|label| label == "open" || label == "打开")
    {
        Some("open")
    } else {
        None
    }
}

fn normalize_dialog_button_label(label: &str) -> String {
    let mut value = label.trim().trim_start_matches('&').trim().to_string();
    for suffix in ["(&S)", "(&O)", "(&F)", "（&S）", "（&O）", "（&F）"] {
        if value.to_lowercase().ends_with(&suffix.to_lowercase()) {
            value.truncate(value.len() - suffix.len());
            break;
        }
    }
    value
        .trim()
        .trim_end_matches('.')
        .trim_end_matches('…')
        .to_lowercase()
}

#[expect(
    clippy::too_many_arguments,
    reason = "dialog identity keeps each native predicate explicit"
)]
fn identify_standard_dialog(
    class_name: &str,
    visible: bool,
    enabled: bool,
    process_id: u32,
    app_process_id: u32,
    has_shell_view: bool,
    buttons: &[String],
) -> Option<&'static str> {
    if class_name != DIALOG_CLASS
        || !visible
        || !enabled
        || process_id == 0
        || process_id == app_process_id
        || !has_shell_view
    {
        return None;
    }
    identify_kind(buttons)
}

fn with_automation<T>(
    operation: impl FnOnce(&IUIAutomation) -> windows_core::Result<T>,
) -> windows_core::Result<T> {
    let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    if initialized.is_err() {
        return Err(initialized.into());
    }
    struct UninitializeCom(bool);
    impl Drop for UninitializeCom {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    let _guard = UninitializeCom(initialized.0 == 0 || initialized.0 == 1);
    unsafe {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        operation(&automation)
    }
}

fn read_current_directory(hwnd: HWND) -> windows_core::Result<String> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let mut matching_values = Vec::new();
        for control_type in [UIA_ComboBoxControlTypeId.0, UIA_EditControlTypeId.0] {
            let condition = automation
                .CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(control_type))?;
            let elements = root.FindAll(TreeScope_Descendants, &condition)?;
            for index in 0..elements.Length()? {
                let element = elements.GetElement(index)?;
                let automation_id = element
                    .CurrentAutomationId()
                    .unwrap_or_default()
                    .to_string();
                let value = element
                    .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .and_then(|pattern| pattern.CurrentValue())
                    .map(|value| value.to_string())
                    .unwrap_or_default();
                if is_directory_control(&automation_id, &value) {
                    matching_values.push(value);
                }
            }
        }
        if matching_values.len() == 1 {
            Ok(matching_values.remove(0))
        } else {
            Err(windows_core::Error::from_hresult(windows_core::HRESULT(
                0x80004005u32 as i32,
            )))
        }
    })
}

fn is_directory_control(automation_id: &str, value: &str) -> bool {
    let id = automation_id.to_lowercase();
    let is_path = is_absolute_directory(value);
    is_path && is_directory_control_identifier(&id)
}

fn is_directory_control_identifier(automation_id: &str) -> bool {
    automation_id.contains("breadcrumb")
        || automation_id.contains("address")
        || automation_id.contains("folder")
        || automation_id == "1001"
}

fn write_directory(hwnd: HWND, target: &str) -> windows_core::Result<()> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let mut candidates = Vec::new();
        for control_type in [UIA_ComboBoxControlTypeId.0, UIA_EditControlTypeId.0] {
            let condition = automation
                .CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(control_type))?;
            let elements = root.FindAll(TreeScope_Descendants, &condition)?;
            for index in 0..elements.Length()? {
                let element = elements.GetElement(index)?;
                let automation_id = element
                    .CurrentAutomationId()
                    .unwrap_or_default()
                    .to_string();
                if !is_directory_control_identifier(&automation_id.to_lowercase()) {
                    continue;
                }
                let value = element
                    .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .and_then(|pattern| pattern.CurrentValue())
                    .map(|value| value.to_string())
                    .unwrap_or_default();
                if is_directory_control(&automation_id, &value) || value.is_empty() {
                    candidates.push(element);
                }
            }
        }
        if candidates.len() != 1 {
            return Err(windows_core::Error::from_hresult(windows_core::HRESULT(
                0x80004005u32 as i32,
            )));
        }
        let element = candidates.remove(0);
        let pattern: IUIAutomationValuePattern = element.GetCurrentPatternAs(UIA_ValuePatternId)?;
        pattern.SetValue(&BSTR::from(target))?;
        element.SetFocus()?;
        let control = element.CurrentNativeWindowHandle()?;
        windows::Win32::UI::WindowsAndMessaging::SendMessageW(
            HWND(control.0),
            windows::Win32::UI::WindowsAndMessaging::WM_KEYDOWN,
            Some(windows::Win32::Foundation::WPARAM(VK_RETURN.0 as usize)),
            Some(LPARAM(0)),
        );
        windows::Win32::UI::WindowsAndMessaging::SendMessageW(
            HWND(control.0),
            windows::Win32::UI::WindowsAndMessaging::WM_KEYUP,
            Some(windows::Win32::Foundation::WPARAM(VK_RETURN.0 as usize)),
            Some(LPARAM(0)),
        );
        Ok(())
    })
}

#[tauri::command]
#[expect(
    clippy::too_many_lines,
    reason = "navigation transaction validates, attempts and independently verifies one dialog session"
)]
pub(crate) async fn navigate_file_dialog_directory(
    app_handle: tauri::AppHandle,
    hwnd: isize,
    process_id: u32,
    target_directory: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hwnd = HWND(hwnd as *mut c_void);
        if !ENABLED.load(Ordering::SeqCst) || !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
            return Ok("unavailable".to_string());
        }
        let mut actual_process_id = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut actual_process_id));
        }
        if actual_process_id != process_id || actual_process_id == std::process::id() {
            return Ok("unavailable".to_string());
        }
        let foreground = unsafe { GetForegroundWindow() };
        if foreground != hwnd && !is_our_companion_foreground(&app_handle, foreground) {
            return Ok("unavailable".to_string());
        }
        let Some(current_session) = identify_dialog(hwnd) else {
            return Ok("unavailable".to_string());
        };
        if current_session.process_id != process_id {
            return Ok("unavailable".to_string());
        }
        let active_matches = ACTIVE_SESSION
            .get()
            .and_then(|active| active.lock().ok())
            .is_some_and(|active| {
                active.as_ref().is_some_and(|session| {
                    session.hwnd == hwnd.0 as isize && session.process_id == process_id
                })
            });
        if !active_matches {
            return Ok("unavailable".to_string());
        }
        if current_session.kind == "save" && !can_navigate_save_dialog(hwnd) {
            return Ok("copy-path".to_string());
        }
        if target_directory.trim().is_empty() {
            return Ok("unavailable".to_string());
        }

        if !is_absolute_directory(&target_directory) {
            return Ok("copy-path".to_string());
        }
        let original_directory = read_current_directory(hwnd).ok();
        let Some(original_directory) =
            original_directory.filter(|path| is_absolute_directory(path))
        else {
            return Ok("copy-path".to_string());
        };
        let original_file_name = if current_session.kind == "save" {
            let Some(file_name) = read_save_file_name(hwnd) else {
                return Ok("copy-path".to_string());
            };
            Some(file_name)
        } else {
            None
        };
        if let Err(error) = write_directory(hwnd, &target_directory) {
            log::debug!("Standard dialog navigation attempt failed: {error}");
            let _ = write_directory(hwnd, &original_directory);
            return Ok("copy-path".to_string());
        }
        std::thread::sleep(std::time::Duration::from_millis(180));
        let read_back = read_current_directory(hwnd).ok();
        let file_name_unchanged = original_file_name
            .as_ref()
            .is_none_or(|original| read_save_file_name(hwnd).as_ref() == Some(original));
        if !file_name_unchanged {
            if let Some(file_name) = original_file_name.as_ref() {
                let _ = write_save_file_name(hwnd, file_name);
            }
        }
        let file_name_restored = original_file_name
            .as_ref()
            .is_none_or(|original| read_save_file_name(hwnd).as_ref() == Some(original));
        if resolve_navigation_result(
            true,
            Some(&target_directory),
            read_back.as_deref(),
            file_name_restored,
        ) == "navigated"
        {
            Ok("navigated".to_string())
        } else {
            let _ = write_directory(hwnd, &original_directory);
            if let Some(file_name) = original_file_name {
                let _ = write_save_file_name(hwnd, &file_name);
            }
            Ok("copy-path".to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn can_navigate_save_dialog(hwnd: HWND) -> bool {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let condition = automation.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_EditControlTypeId.0),
        )?;
        let edits = root.FindAll(TreeScope_Descendants, &condition)?;
        let mut file_name_controls = 0;
        for index in 0..edits.Length()? {
            let element = edits.GetElement(index)?;
            let id = element
                .CurrentAutomationId()
                .unwrap_or_default()
                .to_string();
            if is_save_file_name_control(&id) {
                file_name_controls += 1;
            }
        }
        Ok(file_name_controls == 1)
    })
    .unwrap_or(false)
}

fn read_save_file_name(hwnd: HWND) -> Option<String> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let condition = automation.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_EditControlTypeId.0),
        )?;
        let edits = root.FindAll(TreeScope_Descendants, &condition)?;
        let mut values = Vec::new();
        for index in 0..edits.Length()? {
            let element = edits.GetElement(index)?;
            let id = element
                .CurrentAutomationId()
                .unwrap_or_default()
                .to_string();
            if !is_save_file_name_control(&id) {
                continue;
            }
            let pattern =
                element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)?;
            values.push(pattern.CurrentValue()?.to_string());
        }
        if values.len() == 1 {
            Ok(values.remove(0))
        } else {
            Err(windows_core::Error::from_hresult(windows_core::HRESULT(
                0x80004005u32 as i32,
            )))
        }
    })
    .ok()
}

fn write_save_file_name(hwnd: HWND, value: &str) -> windows_core::Result<()> {
    with_automation(|automation| unsafe {
        let root = automation.ElementFromHandle(hwnd)?;
        let condition = automation.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_EditControlTypeId.0),
        )?;
        let edits = root.FindAll(TreeScope_Descendants, &condition)?;
        let mut controls = Vec::new();
        for index in 0..edits.Length()? {
            let element = edits.GetElement(index)?;
            let id = element
                .CurrentAutomationId()
                .unwrap_or_default()
                .to_string();
            if is_save_file_name_control(&id) {
                controls.push(element);
            }
        }
        if controls.len() != 1 {
            return Err(windows_core::Error::from_hresult(windows_core::HRESULT(
                0x80004005u32 as i32,
            )));
        }
        let pattern: IUIAutomationValuePattern =
            controls.remove(0).GetCurrentPatternAs(UIA_ValuePatternId)?;
        pattern.SetValue(&BSTR::from(value))
    })
}

fn is_save_file_name_control(automation_id: &str) -> bool {
    ["FileNameControlHost", "FileNameControl", "FileName"]
        .iter()
        .any(|known| automation_id.eq_ignore_ascii_case(known))
}

fn is_our_companion_foreground(app: &tauri::AppHandle, foreground: HWND) -> bool {
    let Some(window) = app.get_webview_window(COMPANION_LABEL) else {
        return false;
    };
    window.hwnd().ok() == Some(foreground)
}

fn foreground_is_dialog_or_companion(app: &tauri::AppHandle, session: &DialogSession) -> bool {
    let foreground = unsafe { GetForegroundWindow() };
    foreground.0 as isize == session.hwnd || is_our_companion_foreground(app, foreground)
}

fn same_windows_path(left: &str, right: &str) -> bool {
    normalize_windows_directory(left).eq_ignore_ascii_case(&normalize_windows_directory(right))
}

fn resolve_navigation_result(
    attempted: bool,
    target_directory: Option<&str>,
    read_back_directory: Option<&str>,
    file_name_preserved: bool,
) -> &'static str {
    if !attempted || target_directory.is_none() {
        return "unavailable";
    }
    if !file_name_preserved {
        return "copy-path";
    }
    if read_back_directory
        .zip(target_directory)
        .is_some_and(|(actual, expected)| same_windows_path(actual, expected))
    {
        "navigated"
    } else {
        "copy-path"
    }
}

fn normalize_windows_directory(path: &str) -> String {
    let path = path.replace('/', "\\");
    if path.len() == 2 && path.as_bytes()[1] == b':' {
        return format!("{path}\\");
    }
    if path.len() == 3 && path.as_bytes()[1] == b':' && path.as_bytes()[2] == b'\\' {
        return path;
    }
    if path.starts_with("\\\\") {
        let parts = path.trim_end_matches('\\').split('\\').collect::<Vec<_>>();
        if parts.len() == 4 && !parts[2].is_empty() && !parts[3].is_empty() {
            return format!("{}\\", path.trim_end_matches('\\'));
        }
    }
    path.trim_end_matches('\\').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has_single_filename_control(automation_ids: &[&str]) -> bool {
        automation_ids
            .iter()
            .filter(|id| is_save_file_name_control(id))
            .count()
            == 1
    }

    #[test]
    fn standard_dialog_action_names_are_required() {
        assert_eq!(identify_kind(&["打开".to_string()]), Some("open"));
        assert_eq!(identify_kind(&["Save".to_string()]), Some("save"));
        assert_eq!(
            identify_kind(&["Select Folder".to_string()]),
            Some("folder")
        );
        assert_eq!(identify_kind(&["OK".to_string()]), None);
    }

    #[test]
    fn standard_dialog_identity_requires_a_live_enabled_shell_dialog_and_action() {
        let buttons = vec!["Open".to_string()];
        assert_eq!(
            identify_standard_dialog("#32770", true, true, 10, 20, true, &buttons),
            Some("open")
        );
        assert_eq!(
            identify_standard_dialog("CustomDialog", true, true, 10, 20, true, &buttons),
            None
        );
        assert_eq!(
            identify_standard_dialog("#32770", false, true, 10, 20, true, &buttons),
            None
        );
        assert_eq!(
            identify_standard_dialog("#32770", true, false, 10, 20, true, &buttons),
            None
        );
        assert_eq!(
            identify_standard_dialog("#32770", true, true, 20, 20, true, &buttons),
            None
        );
        assert_eq!(
            identify_standard_dialog("#32770", true, true, 10, 20, false, &buttons),
            None
        );
        assert_eq!(
            identify_standard_dialog("#32770", true, true, 10, 20, true, &["OK".to_string()]),
            None
        );
    }

    #[test]
    fn path_controls_require_a_path_and_a_known_identifier() {
        assert!(is_directory_control("BreadcrumbBar", "C:\\work"));
        assert!(!is_directory_control("filename", "report.docx"));
        assert!(!is_directory_control("random-edit", "C:\\work"));
    }

    #[test]
    fn save_navigation_requires_one_known_filename_control() {
        assert!(has_single_filename_control(&["FileNameControlHost"]));
        assert!(!has_single_filename_control(&[]));
        assert!(!has_single_filename_control(&[
            "FileNameControlHost",
            "FileName"
        ]));
        assert!(!has_single_filename_control(&["random-edit"]));
    }

    #[test]
    fn directory_paths_are_absolute_and_comparison_normalizes_roots() {
        assert!(is_absolute_directory("C:\\work"));
        assert!(is_absolute_directory("\\\\server\\share"));
        assert!(!is_absolute_directory("report.docx"));
        assert!(same_windows_path("c:", "C:\\"));
        assert!(same_windows_path(
            "\\\\server\\share",
            "\\\\server\\share\\"
        ));
    }

    #[test]
    fn navigation_only_reports_success_after_matching_read_back_and_preserved_filename() {
        assert_eq!(
            resolve_navigation_result(true, Some("C:\\work"), Some("c:\\WORK"), true),
            "navigated"
        );
        assert_eq!(
            resolve_navigation_result(true, Some("C:\\work"), None, true),
            "copy-path"
        );
        assert_eq!(
            resolve_navigation_result(true, Some("C:\\work"), Some("C:\\other"), true),
            "copy-path"
        );
        assert_eq!(
            resolve_navigation_result(true, Some("C:\\work"), Some("C:\\work"), false),
            "copy-path"
        );
        assert_eq!(
            resolve_navigation_result(false, Some("C:\\work"), None, true),
            "unavailable"
        );
    }
}
