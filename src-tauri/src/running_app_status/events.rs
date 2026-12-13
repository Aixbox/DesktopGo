use std::cell::RefCell;
use tauri::{Emitter, Manager};
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        WindowsAndMessaging::{
            GetForegroundWindow, GetWindowRect, IsIconic, IsWindowVisible, EVENT_SYSTEM_FOREGROUND,
            WINEVENT_OUTOFCONTEXT,
        },
    },
};

// OUTOFCONTEXT delivers callbacks on the installing event-loop thread. Forward
// only a notification; no titles or process details leave this thread.
thread_local! {
    static HOOK: RefCell<Option<(HWINEVENTHOOK, tauri::AppHandle)>> = const { RefCell::new(None) };
}

pub(crate) fn install(app: &tauri::AppHandle) {
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            None,
            Some(foreground_changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
    };
    if !hook.is_invalid() {
        HOOK.with(|slot| slot.replace(Some((hook, app.clone()))));
    }
}

pub(crate) fn uninstall() {
    if let Some((hook, _)) = HOOK.with(|slot| slot.take()) {
        let _ = unsafe { UnhookWinEvent(hook) };
    }
}

unsafe extern "system" fn foreground_changed(
    _: HWINEVENTHOOK,
    _: u32,
    _: HWND,
    _: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    if let Some(app) = HOOK.with(|slot| slot.borrow().as_ref().map(|(_, app)| app.clone())) {
        // A foreground hook can run inside a nested Win32 message loop. Return
        // before dispatching Tauri messages to avoid re-entering the WebView.
        tauri::async_runtime::spawn(async move { notify(&app, false) });
    }
}

pub(crate) fn visible(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() }
}

pub(crate) fn notify(app: &tauri::AppHandle, launched: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else { return };
    if visible(hwnd) {
        let _ = window.emit("desktopgo://running-app-change", launched);
    }
}

/// A conservative scheduling hint, never a reason to suspend a visible tile.
pub(crate) fn covered(hwnd: HWND) -> bool {
    let front = unsafe { GetForegroundWindow() };
    if front.is_invalid() || front == hwnd || crate::foreground_app::foreground_app_pid() == 0 {
        return false;
    }
    let (mut outer, mut inner) = (RECT::default(), RECT::default());
    (unsafe { GetWindowRect(front, &mut outer).is_ok() && GetWindowRect(hwnd, &mut inner).is_ok() })
        && outer.left <= inner.left
        && outer.top <= inner.top
        && outer.bottom >= inner.bottom
        && outer.right >= inner.right
}
