use super::controls::{
    children, handle, identify_dialog, matches_control, parent, unique, visible, with_automation,
    DialogTarget,
};
use std::path::{Component, Path, Prefix};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::{
    IUIAutomation, IUIAutomationValuePattern, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{IsWindowEnabled, VK_RETURN};
use windows::Win32::UI::Shell::{
    IKnownFolderManager, IShellItem, KnownFolderManager, FFFP_EXACTMATCH, SIGDN,
    SIGDN_DESKTOPABSOLUTEEDITING, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetGUIThreadInfo, GetWindowThreadProcessId, PostMessageW, GUITHREADINFO,
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP,
};
use windows_core::{BSTR, HSTRING};

const BAND_ID: i32 = 41477;

fn absolute_path(value: &str) -> bool {
    let path = Path::new(value);
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    path.is_absolute()
        && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _))
        && !value.contains(['\0', '\r', '\n'])
}

// Only called for the verified breadcrumb toolbar. The localized prefix is not
// part of the value exposed by its edit, and virtual locations have no path.
fn breadcrumb_value(name: &str) -> Option<&str> {
    let name = name.trim();
    let value = if absolute_path(name) {
        name
    } else {
        name.split_once([':', '：'])
            .map_or(name, |(_, value)| value.trim())
    };
    (!value.is_empty()).then_some(value)
}

fn same_path(actual: &str, expected: &str) -> bool {
    let normalize = |path: &str| path.replace('/', "\\").trim_end_matches('\\').to_owned();
    normalize(actual).eq_ignore_ascii_case(&normalize(expected))
}

fn shell_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    unsafe {
        let raw = item.GetDisplayName(kind).ok()?;
        if raw.is_null() {
            return None;
        }
        let name = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0.cast()));
        name.filter(|value| !value.trim().is_empty())
    }
}

// A basename alone cannot identify a directory. Accept the Shell's localized
// editing name only for an exact known-folder match, including redirected paths.
fn known_folder_address(target: &str) -> Option<String> {
    let item: IShellItem = unsafe {
        let manager: IKnownFolderManager =
            CoCreateInstance(&KnownFolderManager, None, CLSCTX_INPROC_SERVER).ok()?;
        let folder = manager
            .FindFolderFromPath(&HSTRING::from(target), FFFP_EXACTMATCH)
            .ok()?;
        folder.GetShellItem(0).ok()?
    };
    if !same_path(&shell_name(&item, SIGDN_FILESYSPATH)?, target) {
        return None;
    }
    shell_name(&item, SIGDN_DESKTOPABSOLUTEEDITING)
}

fn readback_matches<'a>(
    target: &str,
    location: &str,
    alias: impl FnOnce() -> Option<&'a str>,
) -> bool {
    if absolute_path(location) {
        same_path(location, target)
    } else {
        !location.is_empty() && Some(location) == alias()
    }
}

fn value_pattern(automation: &IUIAutomation, hwnd: HWND) -> Option<IUIAutomationValuePattern> {
    unsafe {
        let element = automation.ElementFromHandle(hwnd).ok()?;
        if element.CurrentNativeWindowHandle().ok()? != hwnd {
            return None;
        }
        element.GetCurrentPatternAs(UIA_ValuePatternId).ok()
    }
}

fn value(pattern: &IUIAutomationValuePattern) -> Option<String> {
    Some(unsafe { pattern.CurrentValue().ok()?.to_string() })
}

struct AddressBar {
    toolbar: HWND,
    progress: HWND,
}

impl AddressBar {
    fn find(dialog: &DialogTarget) -> Option<Self> {
        let controls = children(handle(dialog.hwnd));
        let band = unique(
            controls
                .into_iter()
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

    fn valid(&self, dialog: &DialogTarget) -> bool {
        dialog.owns(self.toolbar)
            && matches_control(self.toolbar, "ToolbarWindow32", 1001)
            && matches_control(parent(self.toolbar), "Breadcrumb Parent", 0)
            && parent(parent(self.toolbar)) == self.progress
            && matches_control(self.progress, "msctls_progress32", 0)
            && matches_control(parent(self.progress), "Address Band Root", BAND_ID)
    }

    // Windows may create the combo and edit only after opening a long breadcrumb.
    fn active_edit(&self, dialog: &DialogTarget) -> Option<HWND> {
        let edit = unique(
            children(self.progress)
                .into_iter()
                .filter(|&w| matches_control(w, "Edit", BAND_ID) && visible(w)),
        )?;
        let combo = parent(edit);
        let combo_ex = parent(combo);
        (self.valid(dialog)
            && dialog.owns(edit)
            && !visible(self.toolbar)
            && matches_control(combo, "ComboBox", BAND_ID)
            && matches_control(combo_ex, "ComboBoxEx32", BAND_ID)
            && parent(combo_ex) == self.progress
            && unsafe { IsWindowEnabled(edit).as_bool() }
            && has_thread_focus(edit))
        .then_some(edit)
    }

    // Read only a visible breadcrumb. The edit may still contain our uncommitted input.
    fn directory(&self, automation: &IUIAutomation) -> Option<String> {
        if !visible(self.toolbar)
            || children(self.progress)
                .into_iter()
                .any(|w| matches_control(w, "Edit", BAND_ID) && visible(w))
        {
            return None;
        }
        let element = unsafe { automation.ElementFromHandle(self.toolbar).ok()? };
        if unsafe { element.CurrentNativeWindowHandle().ok()? } != self.toolbar {
            return None;
        }
        let name = unsafe { element.CurrentName().ok()?.to_string() };
        breadcrumb_value(&name).map(str::to_owned)
    }

    fn reveal(&self) -> Option<()> {
        let mut rect = RECT::default();
        unsafe {
            GetClientRect(self.toolbar, &mut rect).ok()?;
            if rect.right < 8 || rect.bottom < 2 || !visible(self.toolbar) {
                return None;
            }
            // A point just beyond the client edge always misses the crumb buttons.
            // Both messages go directly to this toolbar, never to the screen point.
            let point = LPARAM(((rect.right + 1) | ((rect.bottom / 2) << 16)) as isize);
            PostMessageW(Some(self.toolbar), WM_LBUTTONDOWN, WPARAM(1), point).ok()?;
            PostMessageW(Some(self.toolbar), WM_LBUTTONUP, WPARAM(0), point).ok()
        }
    }

    fn commit(&self, dialog: &DialogTarget, edit: HWND) -> Option<()> {
        if self.active_edit(dialog) != Some(edit) {
            return None;
        }
        let key = WPARAM(VK_RETURN.0 as usize);
        unsafe {
            PostMessageW(Some(edit), WM_KEYDOWN, key, LPARAM(0x1c0001)).ok()?;
            PostMessageW(Some(edit), WM_KEYUP, key, LPARAM(0xc01c0001u32 as isize)).ok()
        }
    }
}

fn has_thread_focus(edit: HWND) -> bool {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let thread = GetWindowThreadProcessId(edit, None);
        thread != 0 && GetGUIThreadInfo(thread, &mut info).is_ok() && info.hwndFocus == edit
    }
}

fn wait_until<T>(
    timeout: Duration,
    valid: impl Fn() -> bool,
    ready: impl Fn() -> Option<T>,
) -> Option<T> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline && valid() {
        if let Some(result) = ready() {
            return valid().then_some(result);
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    None
}

fn navigate(
    automation: &IUIAutomation,
    dialog: &DialogTarget,
    target: &str,
    current: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    let valid = || current() && dialog.valid();
    let (bar, original) = wait_until(Duration::from_millis(500), valid, || {
        let bar = AddressBar::find(dialog)?;
        let original = bar.directory(automation)?;
        Some((bar, original))
    })
    .ok_or("read initial breadcrumb")?;
    let filename = if dialog.kind == "save" {
        let control = value_pattern(automation, handle(dialog.filename)).ok_or("find save name")?;
        Some(value(&control).ok_or("read save name")?)
    } else {
        None
    };
    // Never restore stale text after a user edit, a window switch or a failed readback.
    let unchanged = || {
        visible(handle(dialog.filename))
            && dialog.owns(handle(dialog.filename))
            && filename.as_ref().is_none_or(|name| {
                value_pattern(automation, handle(dialog.filename))
                    .and_then(|control| value(&control))
                    .as_ref()
                    == Some(name)
            })
            && valid()
    };
    if absolute_path(&original) && same_path(&original, target) {
        return unchanged().then_some(()).ok_or("check current directory");
    }
    if !unchanged() || !bar.valid(dialog) {
        return Err("check before revealing address");
    }
    bar.reveal().ok_or("reveal address")?;
    let (bar, edit, address) = wait_until(Duration::from_millis(800), valid, || {
        let bar = AddressBar::find(dialog)?;
        let edit = bar.active_edit(dialog)?;
        let address = value_pattern(automation, edit)?;
        let initial = value(&address)?;
        (initial == original || same_path(&initial, &original)).then_some((bar, edit, address))
    })
    .ok_or("match focused address edit")?;
    // The Shell can briefly hide either edit during a focus handoff. Wait
    // for the very same controls, then recheck focus, user text and ownership.
    let edits_visible = || {
        wait_until(Duration::from_millis(250), valid, || {
            (visible(edit) && visible(handle(dialog.filename))).then_some(())
        })
        .is_some()
    };
    if !edits_visible() || !unchanged() {
        return Err("check before editing address");
    }
    let initial = value(&address).ok_or("reread address")?;
    if !(initial == original || same_path(&initial, &original)) {
        return Err("address changed before editing");
    }
    if !valid() || bar.active_edit(dialog) != Some(edit) {
        return Err("confirm address focus");
    }
    unsafe {
        address
            .SetValue(&BSTR::from(target))
            .map_err(|_| "set address")?;
    }
    if !edits_visible() || value(&address).as_deref() != Some(target) || !unchanged() {
        return Err("verify address before commit");
    }
    bar.commit(dialog, edit).ok_or("commit address")?;
    // The shell may replace the toolbar and temporarily hide the filename edit.
    // A hidden edit's last SetValue is never proof that the dialog navigated.
    let alias = std::cell::LazyCell::new(|| known_folder_address(target));
    wait_until(
        Duration::from_millis(2000),
        || current() && dialog.same_host(),
        || {
            let location = AddressBar::find(dialog)?.directory(automation)?;
            (readback_matches(target, &location, || alias.as_deref()) && unchanged()).then_some(())
        },
    )
    .ok_or("verify destination and save name")
}

pub(super) fn navigate_directory(
    dialog: &DialogTarget,
    target: &str,
    current: impl Fn() -> bool,
) -> &'static str {
    // Never resume a request once a different window or session has been seen.
    let expired = std::cell::Cell::new(false);
    let current = || {
        if expired.get() || !current() {
            expired.set(true);
            return false;
        }
        true
    };
    let identified = wait_until(
        Duration::from_millis(300),
        || current() && dialog.valid(),
        || identify_dialog(handle(dialog.hwnd)),
    );
    if identified.as_ref() != Some(dialog) {
        log::info!("File dialog navigation stopped at revalidating active dialog");
        return "unavailable";
    }
    let verified = absolute_path(target)
        && Path::new(target).is_dir()
        && current()
        && with_automation(|automation| {
            navigate(automation, dialog, target, &current)
                .inspect_err(|stage| log::info!("File dialog navigation stopped at {stage}"))
                .ok()
        })
        .is_some();
    navigation_result(current() && dialog.valid(), verified)
}

fn navigation_result(active: bool, verified: bool) -> &'static str {
    if !active {
        "unavailable"
    } else if verified {
        "navigated"
    } else {
        "copy-path"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn breadcrumb_sources_can_be_virtual_or_localized() {
        assert_eq!(breadcrumb_value(r"地址: C:\work"), Some(r"C:\work"));
        assert_eq!(breadcrumb_value(r"C:\work"), Some(r"C:\work"));
        assert_eq!(breadcrumb_value("地址: 下载"), Some("下载"));
        assert_eq!(breadcrumb_value("地址：此电脑"), Some("此电脑"));
        assert_eq!(breadcrumb_value("Adresse: Dieser PC"), Some("Dieser PC"));
        assert_eq!(breadcrumb_value("Address: "), None);
        assert_eq!(
            breadcrumb_value(r"Address: \\server\share"),
            Some(r"\\server\share")
        );
    }

    #[test]
    fn targets_still_require_absolute_disk_or_unc_paths() {
        assert!(absolute_path(r"C:\work"));
        assert!(absolute_path(r"\\server\share"));
        for name in [
            "下载",
            "C:",
            r"\\?\C:\work",
            r"\\.\pipe\x",
            r"\\server",
            "C:\\work\n",
        ] {
            assert!(!absolute_path(name), "{name}");
        }
    }

    #[test]
    fn path_comparison_requires_the_whole_directory() {
        assert!(same_path(r"c:\Work\", "C:/work"));
        assert!(same_path(r"\\server\share", r"\\server\share\"));
        assert!(!same_path(r"C:\work\sub", r"C:\work"));
    }

    #[test]
    fn only_an_active_session_with_matching_breadcrumb_can_report_success() {
        let target = r"C:\work";
        for actual in ["", r"C:\work-old", "work", "此电脑"] {
            assert_eq!(
                navigation_result(true, readback_matches(target, actual, || None)),
                "copy-path"
            );
        }
        let verified = readback_matches(target, r"c:\WORK", || panic!("physical path"));
        assert_eq!(navigation_result(false, verified), "unavailable");
        assert_eq!(navigation_result(true, verified), "navigated");
    }

    #[test]
    fn known_folder_readback_requires_the_exact_shell_alias() {
        let target = r"D:\relocated\downloads";
        let alias = || Some("下载");
        assert!(readback_matches(target, "下载", alias));
        assert!(!readback_matches(target, "下载", || None));
        assert!(!readback_matches(target, "下载记录", alias));
        assert!(!readback_matches(target, r"C:\下载", alias));
    }

    #[test]
    fn failed_readback_and_session_changes_stop_the_wait() {
        let valid = std::cell::Cell::new(true);
        assert_eq!(
            wait_until(
                Duration::from_millis(10),
                || valid.get(),
                || {
                    valid.set(false);
                    Some(())
                }
            ),
            None
        );
        assert_eq!(wait_until(Duration::ZERO, || true, || None::<()>), None);
    }
}
