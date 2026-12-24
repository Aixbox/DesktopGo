//! RegisterHotKey only accepts chords. A double Ctrl is two *completed* taps;
//! waiting for the second release keeps Ctrl+C, Ctrl+V, etc. working normally.
use super::{queue_shortcut, toggle_search_window, Target, DOUBLE_CTRL};
use std::cell::Cell;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::sync::{
    atomic::{AtomicIsize, Ordering},
    mpsc, Mutex,
};
use std::thread;
use std::time::Duration;
use tauri::AppHandle;
use windows::core::{w, PCWSTR};
use windows::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HINSTANCE, LPARAM, LRESULT, WPARAM},
    System::{
        LibraryLoader::GetModuleHandleW,
        Threading::{CreateMutexW, GetCurrentThreadId},
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, VIRTUAL_KEY, VK_CONTROL, VK_LBUTTON, VK_LCONTROL, VK_LWIN,
            VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_RCONTROL, VK_RWIN, VK_SHIFT,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetAncestor, GetForegroundWindow, GetMessageW, PeekMessageW,
            PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, GA_ROOT, HC_ACTION,
            KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLKHF_UP, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP,
            WM_QUIT,
        },
    },
};

const TAP_MS: u32 = 300;
const DOUBLE_TAP_MS: u32 = 400;
const TOGGLE_SEARCH: u32 = WM_APP + 1;

#[derive(Default, Clone, Copy)]
struct Gesture {
    down: Option<u32>,
    last_release: Option<u32>,
}

impl Gesture {
    fn update(&mut self, standalone_ctrl: bool, released: bool, now: u32) -> bool {
        if !standalone_ctrl {
            *self = Self::default();
            return false;
        }
        if !released {
            if self.down.replace(now).is_some() {
                // Repeated keydown or overlapping left/right Ctrl presses.
                *self = Self::default();
            }
            return false;
        }
        let short = self
            .down
            .take()
            .is_some_and(|start| now.wrapping_sub(start) <= TAP_MS);
        let previous = self.last_release.take();
        if !short {
            return false;
        }
        if previous.is_some_and(|last| now.wrapping_sub(last) <= DOUBLE_TAP_MS) {
            return true;
        }
        self.last_release = Some(now);
        false
    }
}

thread_local! {
    static TAPS: Cell<Gesture> = Cell::default();
}

static RECORDER: AtomicIsize = AtomicIsize::new(0);

#[tauri::command]
pub(crate) fn set_shortcut_recording(window: tauri::WebviewWindow, recording: bool) {
    if !matches!(window.label(), "settings" | "main") {
        return;
    }
    if let Ok(hwnd) = window.hwnd() {
        let owner = hwnd.0 as isize;
        if recording {
            RECORDER.store(owner, Ordering::Release);
        } else {
            let _ = RECORDER.compare_exchange(owner, 0, Ordering::AcqRel, Ordering::Acquire);
        }
    }
}

fn blocked() -> bool {
    let recorder = RECORDER.load(Ordering::Acquire);
    if recorder != 0 {
        // In desktop tile mode the onboarding WebView belongs to a child HWND.
        let top = unsafe { GetAncestor(windows::Win32::Foundation::HWND(recorder as _), GA_ROOT) };
        if !top.is_invalid() && top == unsafe { GetForegroundWindow() } {
            return true;
        }
    }
    [
        VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON, VK_MBUTTON,
    ]
    .iter()
    .any(|key| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0)
}

// Only Ctrl timing is retained. Everything else breaks the sequence. Always
// pass input through and defer all Tauri work until the callback has returned.
unsafe extern "system" fn on_key(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let event = &*(l.0 as *const KBDLLHOOKSTRUCT);
        let mut taps = TAPS.take();
        let standalone_ctrl = matches!(
            VIRTUAL_KEY(event.vkCode as u16),
            VK_CONTROL | VK_LCONTROL | VK_RCONTROL
        ) && !event.flags.contains(LLKHF_INJECTED)
            && !blocked();
        if taps.update(standalone_ctrl, event.flags.contains(LLKHF_UP), event.time) {
            let _ = PostThreadMessageW(GetCurrentThreadId(), TOGGLE_SEARCH, WPARAM(0), LPARAM(0));
        }
        TAPS.set(taps);
    }
    CallNextHookEx(None, code, w, l)
}

struct Listener {
    id: u32,
    worker: thread::JoinHandle<()>,
    _reservation: OwnedHandle,
}

static LISTENER: Mutex<Option<Listener>> = Mutex::new(None);

// Unlike RegisterHotKey, a gesture isn't exclusive. Reserve it across the
// release, test and development editions in this Windows session only.
fn reserve(name: PCWSTR) -> Result<OwnedHandle, String> {
    let handle = unsafe { CreateMutexW(None, false, name) }.map_err(|e| e.to_string())?;
    let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let reservation = unsafe { OwnedHandle::from_raw_handle(handle.0) };
    if exists {
        return Err("另一个 DesktopGo 版本正在使用 Ctrl+Ctrl。".into());
    }
    Ok(reservation)
}

fn listen(app: AppHandle, ready: mpsc::SyncSender<u32>) {
    let mut message = MSG::default();
    let hook = unsafe {
        // Ensure the queue exists before the registration can be cancelled.
        let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
        let module = GetModuleHandleW(None)
            .ok()
            .map(|module| HINSTANCE(module.0));
        SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), module, 0)
    };
    let Ok(hook) = hook else {
        log::warn!("Failed to register double Ctrl: {hook:?}");
        return;
    };
    if ready.send(unsafe { GetCurrentThreadId() }).is_ok() {
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
            if message.message == TOGGLE_SEARCH {
                queue_shortcut(
                    &app,
                    Target::Search,
                    DOUBLE_CTRL.into(),
                    toggle_search_window,
                );
            }
        }
    }
    unsafe {
        let _ = UnhookWindowsHookEx(hook);
    }
}

pub(super) fn start(app: &AppHandle) -> Result<(), String> {
    let mut slot = LISTENER.lock().unwrap_or_else(|e| e.into_inner());
    if slot
        .as_ref()
        .is_some_and(|listener| !listener.worker.is_finished())
    {
        return Ok(());
    }
    slot.take();
    let reservation = reserve(w!("Local\\DesktopGo.Search.DoubleCtrl"))?;
    let (ready, started) = mpsc::sync_channel(0);
    let app = app.clone();
    let worker = thread::Builder::new()
        .name("double-ctrl-search".into())
        .spawn(move || listen(app, ready))
        .map_err(|e| e.to_string())?;
    let id = started
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "无法启用连按两次 Ctrl，请改用其他快捷键。")?;
    *slot = Some(Listener {
        id,
        worker,
        _reservation: reservation,
    });
    Ok(())
}

pub(crate) fn stop() -> Result<(), String> {
    let mut slot = LISTENER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(listener) = slot.as_ref().filter(|l| !l.worker.is_finished()) {
        unsafe { PostThreadMessageW(listener.id, WM_QUIT, WPARAM(0), LPARAM(0)) }
            .map_err(|error| error.to_string())?;
    }
    slot.take();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_edition_can_hold_the_gesture_until_it_is_released() {
        let name =
            windows::core::HSTRING::from(format!("Local\\DesktopGo.Test.{}", uuid::Uuid::new_v4()));
        let name = PCWSTR(name.as_ptr());
        let first = reserve(name).unwrap();
        assert!(reserve(name).is_err());
        drop(first);
        assert!(reserve(name).is_ok());
    }

    fn tap(gesture: &mut Gesture, start: u32) -> bool {
        assert!(!gesture.update(true, false, start));
        gesture.update(true, true, start.wrapping_add(50))
    }

    #[test]
    fn only_the_second_release_fires_and_a_third_tap_starts_a_new_pair() {
        let mut gesture = Gesture::default();
        assert!(!tap(&mut gesture, 0));
        assert!(tap(&mut gesture, DOUBLE_TAP_MS));
        assert!(!tap(&mut gesture, 500));
        assert!(!tap(&mut gesture, 901));
        assert!(tap(&mut gesture, 1020));
        assert!(!tap(&mut gesture, u32::MAX - 100));
        assert!(tap(&mut gesture, 40));
    }

    #[test]
    fn consecutive_pairs_fire_once_each_without_a_cooldown_or_overlapping_taps() {
        let mut gesture = Gesture::default();
        let releases = [0, 80, 160, 240, 320, 400].map(|start| tap(&mut gesture, start));
        assert_eq!(releases, [false, true, false, true, false, true]);
    }

    #[test]
    fn hold_repeat_and_unpaired_releases_cancel_the_sequence() {
        let mut gesture = Gesture::default();
        assert!(!tap(&mut gesture, 0));
        assert!(!gesture.update(true, false, 60));
        assert!(!gesture.update(true, true, 370));
        assert!(!tap(&mut gesture, 380));
        assert!(!gesture.update(true, false, 500));
        assert!(!gesture.update(true, false, 510));
        assert!(!gesture.update(true, true, 530));
        assert!(!gesture.update(true, true, 550));
        assert!(!tap(&mut gesture, 600));
    }

    #[test]
    fn other_keys_between_taps_or_during_the_second_press_cancel_the_pair() {
        let mut gesture = Gesture::default();
        assert!(!tap(&mut gesture, 0));
        assert!(!gesture.update(false, false, 80));
        assert!(!tap(&mut gesture, 100));
        assert!(!gesture.update(true, false, 170));
        assert!(!gesture.update(false, false, 180));
        assert!(!gesture.update(true, true, 200));
        assert!(!tap(&mut gesture, 240));
        assert!(tap(&mut gesture, 360));
    }
}
