use super::DragMode;
use windows::Win32::{
    Foundation::{CloseHandle, HWND, POINT},
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL},
        WindowsAndMessaging::{
            GetAncestor, GetClassNameW, GetCursorPos, GetShellWindow, GetWindowThreadProcessId,
            WindowFromPoint, GA_ROOT,
        },
    },
};

pub(super) fn current_mode(can_move: bool) -> DragMode {
    let copy_requested = unsafe { GetAsyncKeyState(i32::from(VK_CONTROL.0)) } < 0;
    mode_for_target(can_move, copy_requested, over_shell_window)
}

fn mode_for_target(
    can_move: bool,
    copy_requested: bool,
    is_shell: impl FnOnce() -> bool,
) -> DragMode {
    if can_move && !copy_requested && is_shell() {
        DragMode::Move
    } else {
        DragMode::Copy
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_desktop_and_explorer_move_unshared_files_by_default() {
        assert_eq!(mode_for_target(true, false, || true), DragMode::Move);
        assert_eq!(mode_for_target(true, false, || false), DragMode::Copy);
        assert_eq!(mode_for_target(true, true, || true), DragMode::Copy);
        assert_eq!(mode_for_target(false, false, || true), DragMode::Copy);
    }
}
