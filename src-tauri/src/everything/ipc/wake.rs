//! An auto-reset event bridges the Rust command queue and the SDK's Win32
//! reply window. A signal sent between draining the queue and waiting persists.
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::Arc,
    time::Duration,
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_FAILED},
    System::Threading::{CreateEventW, SetEvent, INFINITE},
    UI::WindowsAndMessaging::{MsgWaitForMultipleObjectsEx, MWMO_INPUTAVAILABLE, QS_ALLINPUT},
};

#[derive(Clone)]
pub(super) struct Wake(Arc<OwnedHandle>);

impl Wake {
    pub(super) fn new() -> Result<Self, String> {
        let event = unsafe { CreateEventW(None, false, false, None) }.map_err(|e| e.to_string())?;
        // CreateEventW returns an owned kernel handle on success.
        Ok(Self(Arc::new(unsafe {
            OwnedHandle::from_raw_handle(event.0)
        })))
    }

    pub(super) fn notify(&self) -> Result<(), String> {
        unsafe { SetEvent(HANDLE(self.0.as_raw_handle())) }.map_err(|e| e.to_string())
    }

    pub(super) fn same_worker(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub(super) fn wait(&self, remaining: Option<Duration>) -> Result<(), String> {
        let handles = [HANDLE(self.0.as_raw_handle())];
        let status = unsafe {
            MsgWaitForMultipleObjectsEx(
                Some(&handles),
                wait_ms(remaining),
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            )
        };
        if status == WAIT_FAILED {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(())
    }
}

fn wait_ms(remaining: Option<Duration>) -> u32 {
    remaining.map_or(INFINITE, |d| {
        d.as_nanos()
            .div_ceil(1_000_000)
            .min(u128::from(INFINITE - 1)) as u32
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn idle_has_no_polling_deadline_and_an_early_notification_is_not_lost() {
        assert_eq!(wait_ms(None), INFINITE);
        assert_eq!(wait_ms(Some(Duration::from_micros(100))), 1);
        assert_eq!(wait_ms(Some(Duration::ZERO)), 0);
        let wake = Wake::new().unwrap();
        wake.clone().notify().unwrap();
        let start = Instant::now();
        wake.wait(Some(Duration::from_secs(2))).unwrap();
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
