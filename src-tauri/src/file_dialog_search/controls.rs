use std::ffi::c_void;
use windows::core::{Owned, BOOL};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{CUIAutomation8, IUIAutomation, IUIAutomation2};
use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetAncestor, GetClassNameW, GetDlgCtrlID, GetWindowThreadProcessId,
    IsHungAppWindow, IsIconic, IsWindow, IsWindowVisible, SendMessageTimeoutW, GA_PARENT, GA_ROOT,
    SMTO_ABORTIFHUNG, SMTO_ERRORONEXIT, WM_NULL,
};

// Only native identities survive between polls. UIA elements stay in the worker's COM apartment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct DialogTarget {
    pub hwnd: isize,
    pub process_id: u32,
    pub kind: &'static str,
    pub filename: isize,
    pub ok: isize,
}

pub(super) fn handle(raw: isize) -> HWND {
    HWND(raw as *mut c_void)
}

fn process_id(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

pub(super) fn visible(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd).as_bool() }
}

fn class_is(hwnd: HWND, class: &str) -> bool {
    let mut name = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    len > 0
        && name[..len as usize]
            .iter()
            .copied()
            .eq(class.encode_utf16())
}

pub(super) fn shell_view(hwnd: HWND) -> Option<HWND> {
    unique(children(hwnd).into_iter().filter(|&w| is_shell_view(w)))
}

pub(super) fn is_shell_view(hwnd: HWND) -> bool {
    class_is(hwnd, "SHELLDLL_DefView") && visible(hwnd)
}

pub(super) fn candidate_pid(hwnd: HWND) -> Option<u32> {
    if hwnd.0.is_null() || !class_is(hwnd, "#32770") || !visible(hwnd) {
        return None;
    }
    let pid = process_id(hwnd);
    let available = unsafe {
        IsWindow(Some(hwnd)).as_bool()
            && IsWindowEnabled(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && !IsHungAppWindow(hwnd).as_bool()
    };
    // The dialog plugin also hosts standard IFileDialogs in DesktopGo's process.
    // Require the same shell view, control ancestry and UIA checks for both hosts.
    (available && pid != 0).then_some(pid)
}

fn unelevated_process(pid: u32) -> windows_core::Result<bool> {
    unsafe {
        let process = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?);
        let mut token = HANDLE::default();
        OpenProcessToken(*process, TOKEN_QUERY, &mut token)?;
        let token = Owned::new(token);
        let mut elevation = TOKEN_ELEVATION::default();
        let mut length = 0;
        GetTokenInformation(
            *token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        )?;
        Ok(elevation.TokenIsElevated == 0)
    }
}

pub(super) fn with_automation<T>(operation: impl FnOnce(&IUIAutomation) -> Option<T>) -> Option<T> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        let _apartment = Apartment;
        let automation: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
        automation.SetConnectionTimeout(500).ok()?;
        automation.SetTransactionTimeout(500).ok()?;
        automation.SetAutoSetFocus(false).ok()?;
        operation(&automation)
    }
}

pub(super) fn children(hwnd: HWND) -> Vec<HWND> {
    unsafe extern "system" fn collect(child: HWND, data: LPARAM) -> BOOL {
        // EnumChildWindows executes this callback synchronously.
        unsafe { &mut *(data.0 as *mut Vec<HWND>) }.push(child);
        BOOL(1)
    }
    let mut items: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(collect), LPARAM((&raw mut items) as isize));
    }
    items
}

pub(super) fn unique<T>(mut items: impl Iterator<Item = T>) -> Option<T> {
    let first = items.next()?;
    items.next().is_none().then_some(first)
}

pub(super) fn parent(hwnd: HWND) -> HWND {
    unsafe { GetAncestor(hwnd, GA_PARENT) }
}

pub(super) fn matches_control(hwnd: HWND, class: &str, id: i32) -> bool {
    unsafe { GetDlgCtrlID(hwnd) == id && class_is(hwnd, class) }
}

fn identify_kind(label: &str) -> Option<&'static str> {
    let label = label.trim().replace('&', "").to_ascii_lowercase();
    let label = label.trim_end_matches(['.', '…']).trim_end();
    let name = ["(s)", "(o)", "(f)", "（s）", "（o）", "（f）"]
        .iter()
        .find_map(|suffix| label.strip_suffix(suffix))
        .unwrap_or(label)
        .trim_end();
    match name {
        "open" | "打开" => Some("open"),
        "save" | "保存" => Some("save"),
        "select folder" | "选择文件夹" => Some("folder"),
        _ => None,
    }
}

fn filename_id(kind: &str) -> Option<i32> {
    match kind {
        "open" => Some(1148),
        "save" => Some(1001),
        "folder" => Some(1152),
        _ => None,
    }
}

fn filename_matches(edit: HWND, root: HWND, kind: &str) -> bool {
    if !filename_id(kind).is_some_and(|id| matches_control(edit, "Edit", id)) {
        return false;
    }
    let host = parent(edit);
    match kind {
        "open" => {
            matches_control(host, "ComboBox", 1148)
                && matches_control(parent(host), "ComboBoxEx32", 1148)
                && parent(parent(host)) == root
        }
        "save" => class_is(host, "ComboBox"),
        "folder" => host == root,
        _ => false,
    }
}

impl DialogTarget {
    pub fn same_host(&self) -> bool {
        candidate_pid(handle(self.hwnd)) == Some(self.process_id)
    }

    pub fn owns(&self, child: HWND) -> bool {
        process_id(child) == self.process_id
            && unsafe { GetAncestor(child, GA_ROOT) } == handle(self.hwnd)
    }

    pub fn valid(&self) -> bool {
        let dialog = handle(self.hwnd);
        let ok = handle(self.ok);
        let filename = handle(self.filename);
        self.same_host()
            && self.owns(ok)
            && visible(ok)
            && matches_control(ok, "Button", 1)
            && parent(ok) == dialog
            && self.owns(filename)
            && filename_matches(filename, dialog, self.kind)
    }
}

pub(super) fn identify_dialog(hwnd: HWND) -> Option<DialogTarget> {
    let pid = candidate_pid(hwnd)?;
    if !unelevated_process(pid).ok()?
        || unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_NULL,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
                100,
                None,
            )
            .0 == 0
        }
    {
        return None;
    }
    let controls = children(hwnd);
    let shell = unique(controls.iter().copied().filter(|&w| is_shell_view(w)))?;
    let ok = unique(
        controls
            .iter()
            .copied()
            .filter(|&w| matches_control(w, "Button", 1)),
    )?;
    if parent(ok) != hwnd || !visible(ok) || process_id(ok) != pid || process_id(shell) != pid {
        return None;
    }
    with_automation(|automation| unsafe {
        let button = automation.ElementFromHandle(ok).ok()?;
        let kind = identify_kind(&button.CurrentName().ok()?.to_string())?;
        let filename = unique(
            controls
                .iter()
                .copied()
                .filter(|&w| filename_matches(w, hwnd, kind)),
        )?;
        if kind == "save" {
            let host = automation.ElementFromHandle(parent(filename)).ok()?;
            if host.CurrentAutomationId().ok()? != "FileNameControlHost" {
                return None;
            }
        }
        let dialog = DialogTarget {
            hwnd: hwnd.0 as isize,
            process_id: pid,
            kind,
            filename: filename.0 as isize,
            ok: ok.0 as isize,
        };
        (dialog.valid() && visible(filename)).then_some(dialog)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recognized_ok_actions_determine_the_file_control() {
        for label in ["打开(O)", "打开(&O)", "&Open", "Open (O)"] {
            assert_eq!(identify_kind(label).and_then(filename_id), Some(1148));
        }
        for label in ["保存(S)", "保存（&S）", "&Save", "Save (&S)"] {
            assert_eq!(identify_kind(label).and_then(filename_id), Some(1001));
        }
        for label in ["选择文件夹", "选择文件夹(F)", "Select &Folder"] {
            assert_eq!(identify_kind(label).and_then(filename_id), Some(1152));
        }
        for label in ["OK", "Do not select folder", "", "另存为模板"] {
            assert_eq!(identify_kind(label), None);
        }
    }

    #[test]
    fn ambiguous_or_missing_controls_are_rejected() {
        assert_eq!(unique([1].into_iter()), Some(1));
        assert_eq!(unique([1, 2].into_iter()), None);
        assert_eq!(unique(std::iter::empty::<u32>()), None);
        assert_eq!(candidate_pid(HWND::default()), None);
    }
}
