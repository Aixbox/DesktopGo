use super::{controls::handle, wake_watcher, DialogSession};
use std::cell::RefCell;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowThreadProcessId, CHILDID_SELF, EVENT_OBJECT_LOCATIONCHANGE, OBJID_WINDOW,
    WINEVENT_OUTOFCONTEXT,
};

// The Tauri event loop pumps out-of-context notifications and owns the hook.
// Keep the registration even on failure so the 180 ms fallback can take over.
thread_local! {
    static TRACKED: RefCell<Option<Registration>> = const { RefCell::new(None) };
}

struct Registration {
    session: DialogSession,
    hook: HWINEVENTHOOK,
}

impl Drop for Registration {
    fn drop(&mut self) {
        if !self.hook.is_invalid() {
            unsafe {
                let _ = UnhookWinEvent(self.hook);
            }
        }
    }
}

impl Registration {
    fn matches(&self, hook: HWINEVENTHOOK, hwnd: HWND, object: i32, child: i32) -> bool {
        self.hook == hook
            && hwnd == handle(self.session.target.hwnd)
            && object == OBJID_WINDOW.0
            && child == CHILDID_SELF as i32
    }
}

pub(super) fn clear() {
    // Release the borrow before Win32 can call back into the message loop.
    drop(TRACKED.take());
}

pub(super) fn track(session: DialogSession) {
    if TRACKED.with_borrow(|slot| slot.as_ref().is_some_and(|entry| entry.session == session)) {
        return;
    }
    clear();
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(handle(session.target.hwnd), Some(&mut pid)) };
    if thread == 0 || pid != session.target.process_id {
        return;
    }
    let hook = unsafe {
        SetWinEventHook(
            EVENT_OBJECT_LOCATIONCHANGE,
            EVENT_OBJECT_LOCATIONCHANGE,
            None,
            Some(moved),
            pid,
            thread,
            WINEVENT_OUTOFCONTEXT,
        )
    };
    if hook.is_invalid() {
        log::warn!("File dialog location hook unavailable, using periodic updates");
    }
    TRACKED.set(Some(Registration { session, hook }));
}

unsafe extern "system" fn moved(
    hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if event != EVENT_OBJECT_LOCATIONCHANGE {
        return;
    }
    // Nested message loops can deliver events during WebView work. Never call
    // Tauri, move windows or inspect controls here. Unpark coalesces bursts.
    let _ = TRACKED.try_with(|slot| {
        if let Ok(entry) = slot.try_borrow() {
            if entry
                .as_ref()
                .is_some_and(|entry| entry.matches(hook, hwnd, object, child))
            {
                wake_watcher();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::OBJID_CLIENT;

    #[test]
    fn only_the_registered_dialog_itself_can_wake_the_watcher() {
        let entry = Registration {
            session: super::super::tests::session(1),
            hook: HWINEVENTHOOK::default(),
        };
        let dialog = handle(entry.session.target.hwnd);
        let window = OBJID_WINDOW.0;
        let child = CHILDID_SELF as i32;
        assert!(entry.matches(entry.hook, dialog, window, child));
        assert!(!entry.matches(entry.hook, handle(99), window, child));
        assert!(!entry.matches(entry.hook, dialog, OBJID_CLIENT.0, child));
        assert!(!entry.matches(entry.hook, dialog, window, 1));
        assert!(!entry.matches(HWINEVENTHOOK(2 as _), dialog, window, child));
    }
}
