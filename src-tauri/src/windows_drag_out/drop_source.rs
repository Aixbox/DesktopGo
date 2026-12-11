use windows::core::{implement, BOOL, HRESULT};
use windows::Win32::{
    Foundation::{
        CloseHandle, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, POINT,
        S_OK,
    },
    System::{
        Ole::{IDropSource, IDropSource_Impl, DROPEFFECT},
        SystemServices::{MK_RBUTTON, MODIFIERKEYS_FLAGS},
        Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetCapture, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
        },
        WindowsAndMessaging::{
            GetAncestor, GetClassNameW, GetCursorPos, GetShellWindow, GetSystemMetrics,
            GetWindowThreadProcessId, IsChild, WindowFromPoint, GA_ROOT, SM_SWAPBUTTON,
        },
    },
};

#[implement(IDropSource)]
struct FileDropSource;

pub(super) fn new() -> IDropSource {
    FileDropSource.into()
}

pub(super) fn primary_button_pressed() -> bool {
    let key = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    (unsafe { GetAsyncKeyState(i32::from(key.0)) }) < 0
}

pub(super) fn release_source_capture(source: HWND) {
    // A WebView child may still own Win32 capture when JS releases DOM capture.
    // Give OLE a clean capture while the mouse button is still physically down.
    let capture = unsafe { GetCapture() };
    if !capture.is_invalid() && (capture == source || unsafe { IsChild(source, capture) }.as_bool())
    {
        let _ = unsafe { ReleaseCapture() };
    }
}

impl IDropSource_Impl for FileDropSource_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        if escape.as_bool() || keys.contains(MK_RBUTTON) {
            return DRAGDROP_S_CANCEL;
        }
        // OLE can first observe a WebView capture-change message without MK_LBUTTON.
        if primary_button_pressed() {
            return S_OK;
        }
        if over_shell_window() {
            DRAGDROP_S_DROP
        } else {
            DRAGDROP_S_CANCEL
        }
    }

    fn GiveFeedback(&self, _: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

fn window_class(hwnd: HWND) -> String {
    let mut name = [0u16; 64];
    let length = unsafe { GetClassNameW(hwnd, &mut name) }.max(0) as usize;
    String::from_utf16_lossy(&name[..length])
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn over_shell_window() -> bool {
    let mut cursor = POINT::default();
    if unsafe { GetCursorPos(&mut cursor) }.is_err() {
        return false;
    }
    let target = unsafe { GetAncestor(WindowFromPoint(cursor), GA_ROOT) };
    let pid = window_pid(target);
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    match window_class(target).as_str() {
        "CabinetWClass" | "ExploreWClass" => is_explorer(pid),
        "Progman" | "WorkerW" => pid == window_pid(unsafe { GetShellWindow() }),
        _ => false,
    }
}

fn is_explorer(pid: u32) -> bool {
    if pid == window_pid(unsafe { GetShellWindow() }) {
        return true;
    }
    // Explorer can run folder windows in separate processes.
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) })
    else {
        return false;
    };
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    let result = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(path.as_mut_ptr()),
            &mut length,
        )
    };
    let _ = unsafe { CloseHandle(process) };
    let Some(root) = std::env::var_os("SystemRoot") else {
        return false;
    };
    result.is_ok()
        && String::from_utf16_lossy(&path[..length as usize]).eq_ignore_ascii_case(
            &std::path::Path::new(&root)
                .join("explorer.exe")
                .to_string_lossy(),
        )
}
