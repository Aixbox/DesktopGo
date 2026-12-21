use std::io;
use std::path::PathBuf;
use windows::core::w;
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};
use winreg::enums::{HKEY_CURRENT_USER, REG_EXPAND_SZ, REG_SZ};
use winreg::{RegKey, RegValue};

const BINARY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/desktopgo-cli.exe"));

pub(super) fn executable(product: &str) -> io::Result<PathBuf> {
    let command = crate::edition::for_product(product).cli;
    dirs::data_local_dir()
        .map(|base| {
            base.join(product)
                .join("bin")
                .join(format!("{command}.exe"))
        })
        .ok_or_else(|| io::ErrorKind::NotFound.into())
}

fn contains_directory(path: &str, directory: &str) -> bool {
    path.split(';').any(|entry| {
        entry
            .trim()
            .trim_matches('"')
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(directory)
    })
}

fn user_path(key: &RegKey) -> io::Result<(String, winreg::enums::RegType)> {
    let value = match key.get_raw_value("Path") {
        Ok(raw) => raw,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok((String::new(), REG_EXPAND_SZ));
        }
        Err(error) => return Err(error),
    };
    let (pairs, remainder) = value.bytes.as_chunks::<2>();
    if !matches!(value.vtype, REG_EXPAND_SZ | REG_SZ) || !remainder.is_empty() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let units: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
    let text = String::from_utf16(&units).map_err(|_| io::ErrorKind::InvalidData)?;
    Ok((text.trim_end_matches('\0').to_owned(), value.vtype))
}

fn add_directory(directory: &str) -> io::Result<()> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Environment")?;
    let (mut path, vtype) = user_path(&key)?;
    if contains_directory(&path, directory) {
        return Ok(());
    }
    if !path.is_empty() && !path.ends_with(';') {
        path.push(';');
    }
    path.push_str(directory);
    path.push('\0');
    let bytes = path.encode_utf16().flat_map(u16::to_le_bytes).collect();
    key.set_raw_value("Path", &RegValue { bytes, vtype })?;
    unsafe {
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(w!("Environment").as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            1000,
            None,
        );
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct CliStatus {
    path: PathBuf,
    installed: bool,
    current: bool,
}

pub(super) fn status(product: &str, install: bool) -> io::Result<CliStatus> {
    let path = executable(product)?;
    let directory = path.parent().unwrap();
    let name = directory.to_str().ok_or(io::ErrorKind::InvalidData)?;
    if install {
        std::fs::create_dir_all(directory)?;
        let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&temporary, BINARY)?;
        if let Err(error) = std::fs::rename(&temporary, &path) {
            let _ = std::fs::remove_file(temporary);
            return Err(error);
        }
        add_directory(name)?;
    }
    let installed = path.is_file();
    let current = installed
        && std::fs::read(&path)? == BINARY
        && contains_directory(
            &user_path(&RegKey::predef(HKEY_CURRENT_USER).open_subkey("Environment")?)?.0,
            name,
        );
    Ok(CliStatus {
        path,
        installed,
        current,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_whole_path_entries_without_expanding_variables() {
        let path = r#"%SystemRoot%;"C:\DesktopGo\Bin\";D:\Tools"#;
        assert!(contains_directory(path, r"c:\desktopgo\bin"));
        assert!(!contains_directory(path, r"C:\DesktopGo"));
    }
}
