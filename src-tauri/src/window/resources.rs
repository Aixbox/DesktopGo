//! Resource policy for the main WebView only. Window recreation, a quick
//! reopen and a late TrySuspend callback must never suspend a visible view.
use std::{sync::Mutex, time::Duration};

use tauri::{Emitter, Manager, WebviewWindow, WindowEvent};
use tokio_util::sync::CancellationToken;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    },
    TrySuspendCompletedHandler,
};
use windows::{
    core::Interface,
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{IsIconic, IsWindow, IsWindowVisible},
    },
};

use crate::{ai::AiRunRegistry, MainWindowState};

const TRIM_AFTER: Duration = Duration::from_secs(30);
const SUSPEND_AFTER: Duration = Duration::from_secs(300);
#[derive(Default)]
struct IdleSession(Mutex<Option<CancellationToken>>);

static IDLE: IdleSession = IdleSession(Mutex::new(None));

fn inactive(hwnd: HWND) -> bool {
    unsafe {
        IsWindow(Some(hwnd)).as_bool()
            && (!IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool())
    }
}

fn busy(window: &WebviewWindow) -> bool {
    let state = window.state::<MainWindowState>();
    !state.ready.load(std::sync::atomic::Ordering::Acquire)
        || state
            .desktop_tile_transitioning
            .load(std::sync::atomic::Ordering::Acquire)
        || crate::windows_drag_out::is_active()
        || crate::icons::library_busy()
        || window.state::<AiRunRegistry>().busy()
}

impl IdleSession {
    fn start(&self) -> Option<CancellationToken> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return None;
        }
        let token = CancellationToken::new();
        *slot = Some(token.clone());
        Some(token)
    }

    fn cancel(&self) -> bool {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(token) = slot.take() {
            token.cancel();
            return true;
        }
        false
    }
}

pub(crate) fn resume(window: &WebviewWindow) -> bool {
    if !IDLE.cancel() {
        return false;
    }
    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        if let Ok(view) = core.cast::<ICoreWebView2_3>() {
            let _ = view.Resume();
        }
        if let Ok(view) = core.cast::<ICoreWebView2_19>() {
            let _ = view.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
        }
        let _ = controller.SetIsVisible(true);
    });
    true
}

fn reduce(window: &WebviewWindow, token: CancellationToken, suspend: bool) {
    // Do not dispatch window messages from within Wry's WebView callback.
    let Ok(hwnd) = window.hwnd() else { return };
    if token.is_cancelled() || !inactive(hwnd) || busy(window) {
        return;
    }
    if !suspend {
        let _ = window.emit("desktopgo://trim-icon-cache", ());
    }
    let handle = hwnd.0 as isize;
    let current = window.clone();
    let _ = window.with_webview(move |webview| unsafe {
        let hwnd = HWND(handle as *mut _);
        if token.is_cancelled() || !inactive(hwnd) || busy(&current) {
            return;
        }
        let controller = webview.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        if let Ok(view) = core.cast::<ICoreWebView2_19>() {
            let _ = view.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
        }
        if !suspend {
            return;
        }
        let Ok(view) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        // TrySuspend requires an invisible controller, not just a hidden HWND.
        if controller.SetIsVisible(false).is_err() {
            return;
        }
        let pending = view.clone();
        let done = TrySuspendCompletedHandler::create(Box::new(move |_, _| {
            if token.is_cancelled() || !inactive(hwnd) {
                let _ = pending.Resume();
            }
            Ok(())
        }));
        let _ = view.TrySuspend(&done);
    });
}

async fn wait(token: &CancellationToken, duration: Duration) -> bool {
    tokio::select! {
        _ = token.cancelled() => false,
        _ = tokio::time::sleep(duration) => true,
    }
}

pub(crate) fn hide(window: &WebviewWindow) {
    crate::hidden_icons::revoke(window.app_handle(), window.label());
    let Some(token) = IDLE.start() else { return };
    let _ = window.emit("desktopgo://launchpad-hidden", ());
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        if !wait(&token, TRIM_AFTER).await {
            return;
        }
        reduce(&window, token.clone(), false);
        if !wait(&token, SUSPEND_AFTER - TRIM_AFTER).await {
            return;
        }
        while !token.is_cancelled() && busy(&window) {
            if !wait(&token, TRIM_AFTER).await {
                return;
            }
        }
        reduce(&window, token, true);
    });
}

pub(crate) fn install(window: &WebviewWindow) {
    IDLE.cancel();
    if window.hwnd().is_ok_and(inactive) {
        hide(window);
    }
    let app = window.app_handle().clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Destroyed => {
            IDLE.cancel();
        }
        WindowEvent::Resized(_) | WindowEvent::Focused(true) => {
            let Some(main) = app.get_webview_window("main") else {
                return;
            };
            if main.hwnd().is_ok_and(inactive) {
                hide(&main);
            } else if resume(&main) {
                let _ = main.emit("desktopgo://launchpad-restored", ());
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_reopen_invalidates_delayed_trim_and_suspend_without_duplicate_timers() {
        let idle = IdleSession::default();
        let pending = idle.start().unwrap();
        assert!(idle.start().is_none());
        assert!(idle.cancel());
        assert!(!idle.cancel());
        let replacement = idle.start().unwrap();
        assert!(pending.is_cancelled());
        assert!(!replacement.is_cancelled());
        idle.cancel();
        assert!(replacement.is_cancelled());
    }
}
