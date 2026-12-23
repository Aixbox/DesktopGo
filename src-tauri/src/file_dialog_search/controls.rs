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
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation, IUIAutomation2, UIA_ButtonControlTypeId,
    UIA_SplitButtonControlTypeId,
};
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

pub(super) const BAND_ID: i32 = 41477;

pub(super) struct AddressBar {
    pub(super) toolbar: HWND,
    pub(super) progress: HWND,
}

impl AddressBar {
    pub(super) fn find(dialog: &DialogTarget) -> Option<Self> {
        Self::from_controls(dialog, &children(handle(dialog.hwnd)))
    }

    fn from_controls(dialog: &DialogTarget, controls: &[HWND]) -> Option<Self> {
        let band = unique(
            controls
                .iter()
                .copied()
                .filter(|&w| matches_control(w, "Address Band Root", BAND_ID)),
        )?;
        if !dialog.owns(band) {
            return None;
        }
        let toolbar = unique(
            children(band)
                .into_iter()
                .filter(|&w| matches_control(w, "ToolbarWindow32", 1001)),
        )?;
        let bar = Self {
            toolbar,
            progress: parent(parent(toolbar)),
        };
        (parent(bar.progress) == band && bar.valid(dialog)).then_some(bar)
    }

    pub(super) fn valid(&self, dialog: &DialogTarget) -> bool {
        dialog.owns(self.toolbar)
            && matches_control(self.toolbar, "ToolbarWindow32", 1001)
            && matches_control(parent(self.toolbar), "Breadcrumb Parent", 0)
            && parent(parent(self.toolbar)) == self.progress
            && matches_control(self.progress, "msctls_progress32", 0)
            && matches_control(parent(self.progress), "Address Band Root", BAND_ID)
    }
}

// IFileDialog::SetOkButtonLabel can change the caption independently of the
// dialog mode. The Shell's filename controls have distinct IDs and parents.
fn filename_kind(edit: HWND, root: HWND) -> Option<&'static str> {
    if !class_is(edit, "Edit") {
        return None;
    }
    let host = parent(edit);
    match unsafe { GetDlgCtrlID(edit) } {
        1152 if host == root => Some("folder"),
        1148 if matches_control(host, "ComboBox", 1148)
            && matches_control(parent(host), "ComboBoxEx32", 1148)
            && parent(parent(host)) == root =>
        {
            Some("open")
        }
        // Also require the FileNameControlHost automation ID before accepting a save dialog.
        1001 if class_is(host, "ComboBox") => Some("save"),
        _ => None,
    }
}

fn dialog_fields(hwnd: HWND, pid: u32, controls: &[HWND]) -> Option<DialogTarget> {
    let ok = unique(
        controls
            .iter()
            .copied()
            .filter(|&w| matches_control(w, "Button", 1)),
    )?;
    let (filename, kind) = unique(
        controls
            .iter()
            .copied()
            .filter_map(|edit| filename_kind(edit, hwnd).map(|kind| (edit, kind))),
    )?;
    Some(DialogTarget {
        hwnd: hwnd.0 as isize,
        process_id: pid,
        kind,
        filename: filename.0 as isize,
        ok: ok.0 as isize,
    })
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
            && filename_kind(filename, dialog) == Some(self.kind)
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
    let dialog = dialog_fields(hwnd, pid, &controls)?;
    if !dialog.owns(shell)
        || !matches_control(shell, "SHELLDLL_DefView", 1121)
        || !matches_control(parent(shell), "CtrlNotifySink", 0)
        || !dialog.valid()
        || !visible(handle(dialog.filename))
    {
        return None;
    }
    AddressBar::from_controls(&dialog, &controls)?;
    with_automation(|automation| unsafe {
        let ok = handle(dialog.ok);
        let button = automation.ElementFromHandle(ok).ok()?;
        let button_type = button.CurrentControlType().ok()?;
        if button.CurrentNativeWindowHandle().ok()? != ok
            || button.CurrentProcessId().ok()? as u32 != pid
            || (button_type != UIA_ButtonControlTypeId
                && button_type != UIA_SplitButtonControlTypeId)
        {
            return None;
        }
        let filename = handle(dialog.filename);
        if dialog.kind == "save" {
            let host = automation.ElementFromHandle(parent(filename)).ok()?;
            if host.CurrentAutomationId().ok()? != "FileNameControlHost" {
                return None;
            }
        }
        (dialog.valid() && visible(filename)).then_some(dialog)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::HSTRING;
    use windows::Win32::UI::Controls::{
        InitCommonControlsEx, ICC_USEREX_CLASSES, INITCOMMONCONTROLSEX,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SetWindowLongW, SetWindowTextW, CBS_DROPDOWN, GWL_ID,
        HMENU, HWND_MESSAGE, WINDOW_STYLE, WS_CHILD,
    };

    // Native controls under a message-only parent never appear on a desktop.
    struct Fields(HWND);

    impl Fields {
        fn new() -> Self {
            Self(child(HWND_MESSAGE, "Static", 0))
        }

        fn identify(&self) -> Option<DialogTarget> {
            dialog_fields(self.0, std::process::id(), &children(self.0))
        }
    }

    impl Drop for Fields {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0).unwrap() };
        }
    }

    fn child(parent: HWND, class: &str, id: isize) -> HWND {
        let mut style = WS_CHILD;
        if matches!(class, "ComboBoxEx32" | "ComboBox") {
            style |= WINDOW_STYLE(CBS_DROPDOWN as u32);
        }
        unsafe {
            CreateWindowExW(
                Default::default(),
                &HSTRING::from(class),
                None,
                style,
                0,
                0,
                100,
                30,
                Some(parent),
                Some(HMENU(id as *mut _)),
                None,
                None,
            )
            .unwrap()
        }
    }

    #[test]
    fn custom_button_captions_do_not_change_the_shell_input_kind() {
        let init = INITCOMMONCONTROLSEX {
            dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_USEREX_CLASSES,
        };
        assert!(unsafe { InitCommonControlsEx(&init).as_bool() });
        for (kind, caption) in [
            ("folder", "选择文件夹"),
            ("open", "打开(O)"),
            ("save", "保存(S)"),
        ] {
            let fields = Fields::new();
            let ok = child(fields.0, "Button", 1);
            let edit = match kind {
                "folder" => child(fields.0, "Edit", 1152),
                "open" => {
                    let combo = child(fields.0, "ComboBoxEx32", 1148);
                    let edit = children(combo)
                        .into_iter()
                        .find(|&w| class_is(w, "Edit"))
                        .unwrap();
                    unsafe { SetWindowLongW(edit, GWL_ID, 1148) };
                    edit
                }
                _ => {
                    let combo = child(fields.0, "ComboBox", 0);
                    children(combo)
                        .into_iter()
                        .find(|&w| class_is(w, "Edit"))
                        .unwrap()
                }
            };
            for label in [caption, "确认", "选取目录", "Choose this location"] {
                unsafe { SetWindowTextW(ok, &HSTRING::from(label)).unwrap() };
                let target = fields.identify().unwrap();
                assert_eq!(target.kind, kind);
                assert_eq!(handle(target.filename), edit);
                assert_eq!(handle(target.ok), ok);
            }
        }
    }

    #[test]
    fn missing_duplicate_or_misplaced_dialog_fields_are_rejected() {
        let fields = Fields::new();
        let nested = child(fields.0, "Static", 0);
        child(fields.0, "Button", 1);
        assert!(fields.identify().is_none());
        child(nested, "Edit", 1152);
        child(fields.0, "Edit", 1148);
        child(fields.0, "Edit", 1001);
        assert!(fields.identify().is_none());
        let fields = Fields::new();
        child(fields.0, "Edit", 1152);
        assert!(fields.identify().is_none());
        child(fields.0, "Button", 1);
        let dialog = fields.identify().unwrap();
        assert!(AddressBar::from_controls(&dialog, &children(fields.0)).is_none());
        child(fields.0, "ComboBox", 0);
        assert!(fields.identify().is_none());
    }

    #[test]
    fn ambiguous_or_missing_controls_are_rejected() {
        assert_eq!(unique([1].into_iter()), Some(1));
        assert_eq!(unique([1, 2].into_iter()), None);
        assert_eq!(unique(std::iter::empty::<u32>()), None);
        assert_eq!(candidate_pid(HWND::default()), None);
    }
}
