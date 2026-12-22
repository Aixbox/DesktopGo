use super::controls::{
    children, handle, identify_dialog, matches_control, parent, unique, visible, with_automation,
    DialogTarget,
};
use std::path::{Component, Path, Prefix};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::UI::Accessibility::{
    IUIAutomation, IUIAutomationValuePattern, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{IsWindowEnabled, VK_RETURN};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, PostMessageW, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP,
};
use windows_core::BSTR;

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

fn extract_directory(name: &str) -> Option<&str> {
    let (label, path) = name.split_once([':', '：'])?;
    let path = path.trim();
    ((label.trim() == "地址" || label.trim().eq_ignore_ascii_case("address"))
        && absolute_path(path))
    .then_some(path)
}

fn same_path(actual: &str, expected: &str) -> bool {
    let normalize = |path: &str| path.replace('/', "\\").trim_end_matches('\\').to_owned();
    normalize(actual).eq_ignore_ascii_case(&normalize(expected))
}

fn readback_matches(target: &str, directory: Option<&str>) -> bool {
    directory.is_some_and(|path| same_path(path, target))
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
    edit: HWND,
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
        let controls = children(band);
        let toolbar = unique(
            controls
                .iter()
                .copied()
                .filter(|&w| matches_control(w, "ToolbarWindow32", 1001)),
        )?;
        let edit = unique(
            controls
                .into_iter()
                .filter(|&w| matches_control(w, "Edit", BAND_ID)),
        )?;
        let bar = Self {
            toolbar,
            progress: parent(parent(toolbar)),
            edit,
        };
        bar.valid(dialog).then_some(bar)
    }

    fn valid(&self, dialog: &DialogTarget) -> bool {
        let combo = parent(self.edit);
        let combo_ex = parent(combo);
        dialog.owns(self.toolbar)
            && dialog.owns(self.edit)
            && matches_control(self.toolbar, "ToolbarWindow32", 1001)
            && matches_control(parent(self.toolbar), "Breadcrumb Parent", 0)
            && parent(parent(self.toolbar)) == self.progress
            && matches_control(self.progress, "msctls_progress32", 0)
            && matches_control(parent(self.progress), "Address Band Root", BAND_ID)
            && matches_control(self.edit, "Edit", BAND_ID)
            && matches_control(combo, "ComboBox", BAND_ID)
            && matches_control(combo_ex, "ComboBoxEx32", BAND_ID)
            && parent(combo_ex) == self.progress
    }

    // Read only a visible breadcrumb. The edit may still contain our uncommitted input.
    fn directory(&self, automation: &IUIAutomation) -> Option<String> {
        if !visible(self.toolbar) || visible(self.edit) {
            return None;
        }
        let name = unsafe {
            automation
                .ElementFromHandle(self.toolbar)
                .ok()?
                .CurrentName()
                .ok()?
                .to_string()
        };
        extract_directory(&name).map(str::to_owned)
    }

    fn reveal(&self) -> Option<()> {
        let mut rect = RECT::default();
        unsafe {
            GetClientRect(self.toolbar, &mut rect).ok()?;
            if rect.right < 8 || rect.bottom < 2 || !visible(self.toolbar) || visible(self.edit) {
                return None;
            }
            let point = LPARAM(((rect.right - 4) | ((rect.bottom / 2) << 16)) as isize);
            PostMessageW(Some(self.toolbar), WM_LBUTTONDOWN, WPARAM(1), point).ok()?;
            PostMessageW(Some(self.toolbar), WM_LBUTTONUP, WPARAM(0), point).ok()
        }
    }

    fn editing(&self) -> bool {
        visible(self.edit)
            && !visible(self.toolbar)
            && unsafe { IsWindowEnabled(self.edit).as_bool() }
    }

    fn commit(&self) -> Option<()> {
        let key = WPARAM(VK_RETURN.0 as usize);
        unsafe {
            PostMessageW(Some(self.edit), WM_KEYDOWN, key, LPARAM(0x1c0001)).ok()?;
            PostMessageW(
                Some(self.edit),
                WM_KEYUP,
                key,
                LPARAM(0xc01c0001u32 as isize),
            )
            .ok()
        }
    }
}

fn wait_until(timeout: Duration, valid: impl Fn() -> bool, ready: impl Fn() -> bool) -> Option<()> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline && valid() {
        if ready() {
            return valid().then_some(());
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
) -> Option<()> {
    let bar = AddressBar::find(dialog)?;
    let original = bar.directory(automation)?;
    let filename = if dialog.kind == "save" {
        let control = value_pattern(automation, handle(dialog.filename))?;
        Some((value(&control)?, control))
    } else {
        None
    };
    // Never restore stale text after a user edit, a window switch or a failed readback.
    let valid = || current() && dialog.valid() && bar.valid(dialog);
    let unchanged = || {
        visible(handle(dialog.filename))
            && filename
                .as_ref()
                .is_none_or(|(name, control)| value(control).as_ref() == Some(name))
            && valid()
    };
    if !unchanged() {
        return None;
    }
    if same_path(&original, target) {
        return Some(());
    }
    bar.reveal()?;
    wait_until(Duration::from_millis(800), valid, || bar.editing())?;
    let address = value_pattern(automation, bar.edit)?;
    if !same_path(&value(&address)?, &original) || !unchanged() || !bar.editing() {
        return None;
    }
    unsafe {
        address.SetValue(&BSTR::from(target)).ok()?;
    }
    if value(&address)? != target || !unchanged() || !bar.editing() {
        return None;
    }
    bar.commit()?;
    // FileNameControlHost briefly hides its edit while the shell switches folders.
    // Keep checking identity throughout, and wait for visibility before reading it.
    wait_until(Duration::from_millis(1600), valid, || {
        visible(handle(dialog.filename))
            && readback_matches(target, bar.directory(automation).as_deref())
    })?;
    unchanged().then_some(())
}

pub(super) fn navigate_directory(
    dialog: &DialogTarget,
    target: &str,
    current: impl Fn() -> bool,
) -> &'static str {
    if !current() || identify_dialog(handle(dialog.hwnd)).as_ref() != Some(dialog) {
        return "unavailable";
    }
    let verified = absolute_path(target)
        && Path::new(target).is_dir()
        && current()
        && with_automation(|automation| navigate(automation, dialog, target, &current)).is_some();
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
    fn only_physical_breadcrumb_names_are_accepted() {
        assert_eq!(extract_directory(r"地址: C:\work"), Some(r"C:\work"));
        assert_eq!(
            extract_directory(r"Address: \\server\share"),
            Some(r"\\server\share")
        );
        for name in [
            r"文件名: C:\work",
            "地址: 这台电脑",
            "Address: C:",
            r"Address: \\?\C:\work",
            r"Address: \\.\pipe\x",
            r"Address: \\server",
        ] {
            assert_eq!(extract_directory(name), None, "{name}");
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
        for actual in [None, Some(r"C:\work-old")] {
            assert_eq!(
                navigation_result(true, readback_matches(target, actual)),
                "copy-path"
            );
        }
        let verified = readback_matches(target, Some(r"c:\WORK"));
        assert_eq!(navigation_result(false, verified), "unavailable");
        assert_eq!(navigation_result(true, verified), "navigated");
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
                    true
                }
            ),
            None
        );
        assert_eq!(wait_until(Duration::ZERO, || true, || false), None);
    }
}
