//! Resolve the active app, including the app directly behind the focused Launchpad.

use windows::core::{w, BOOL};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, GetClassNameW, GetForegroundWindow, GetWindowLongPtrW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
};

fn owner_pid(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn window_class(hwnd: HWND) -> String {
    let mut buffer = [0; 96];
    let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
    String::from_utf16_lossy(&buffer[..len as usize])
}

fn app_pid(hwnd: HWND) -> u32 {
    match window_class(hwnd).as_str() {
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" => 0,
        "ApplicationFrameWindow" => unsafe {
            FindWindowExW(Some(hwnd), None, w!("Windows.UI.Core.CoreWindow"), None)
                .map(owner_pid)
                .unwrap_or(0)
        },
        _ => owner_pid(hwnd),
    }
}

unsafe extern "system" fn first_external_window(hwnd: HWND, data: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool()
        || IsIconic(hwnd).as_bool()
        || owner_pid(hwnd) == std::process::id()
        || GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0
    {
        return true.into();
    }
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        (&raw mut cloaked).cast(),
        std::mem::size_of::<u32>() as u32,
    );
    let pid = app_pid(hwnd);
    if cloaked != 0 || pid == 0 {
        return true.into();
    }
    // EnumWindows calls synchronously in Z order. Stop at the first app even if unpinned.
    *(data.0 as *mut u32) = pid;
    false.into()
}

pub(crate) fn foreground_app_pid() -> u32 {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_invalid() {
        return 0;
    }
    if owner_pid(hwnd) != std::process::id() {
        return app_pid(hwnd);
    }
    let mut pid = 0u32;
    let _ = unsafe { EnumWindows(Some(first_external_window), LPARAM((&raw mut pid) as isize)) };
    pid
}
