//! Read process identities in the current Windows session, including processes with no windows.

use std::collections::HashSet;

use windows::core::{Owned, Result, PWSTR};
use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_FILES, HANDLE};
use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

#[derive(Default)]
pub(crate) struct ProcessSnapshot {
    pub image_paths: HashSet<String>,
    pub app_user_model_ids: HashSet<String>,
    pub foreground_image: Option<String>,
    pub foreground_app_id: Option<String>,
}

impl ProcessSnapshot {
    /// A foreground switch alone doesn't need another walk of every process.
    pub(crate) fn update_foreground(&mut self, images: bool, app_ids: bool) {
        let pid = crate::foreground_app::foreground_app_pid();
        let process = (pid != 0).then(|| open_process(pid).ok()).flatten();
        self.foreground_image = process
            .as_ref()
            .filter(|_| images)
            .and_then(|p| image_path(**p));
        self.foreground_app_id = process
            .as_ref()
            .filter(|_| app_ids)
            .and_then(|p| app_user_model_id(**p));
        self.image_paths.extend(self.foreground_image.clone());
        self.app_user_model_ids
            .extend(self.foreground_app_id.clone());
    }

    pub(crate) fn read(include_images: bool, include_app_user_model_ids: bool) -> Result<Self> {
        let session = process_session(std::process::id())?;
        // ToolHelp and OpenProcess both return owned handles.
        let snapshot = unsafe { Owned::new(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?) };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut processes = Self::default();
        let foreground = crate::foreground_app::foreground_app_pid();
        let mut next = unsafe { Process32FirstW(*snapshot, &mut entry) };
        while next.is_ok() {
            let pid = entry.th32ProcessID;
            if process_session(pid).is_ok_and(|value| value == session) {
                if let Ok(process) = open_process(pid) {
                    if include_images {
                        let image = image_path(*process);
                        if pid == foreground {
                            processes.foreground_image = image.clone();
                        }
                        processes.image_paths.extend(image);
                    }
                    if include_app_user_model_ids {
                        let id = app_user_model_id(*process);
                        if pid == foreground {
                            processes.foreground_app_id = id.clone();
                        }
                        processes.app_user_model_ids.extend(id);
                    }
                }
            }
            next = unsafe { Process32NextW(*snapshot, &mut entry) };
        }
        match next {
            Err(error) if error.code() == ERROR_NO_MORE_FILES.to_hresult() => Ok(processes),
            outcome => outcome.map(|()| processes),
        }
    }
}

pub(crate) fn normalize_image_path(path: &str) -> String {
    let path = path.trim().replace('/', "\\").to_lowercase();
    if let Some(unc) = path.strip_prefix(r"\\?\unc\") {
        return format!(r"\\{unc}");
    }
    path.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or(path)
}

pub(crate) fn process_image_path(pid: u32) -> Option<String> {
    image_path(*open_process(pid).ok()?)
}

fn process_session(pid: u32) -> Result<u32> {
    let mut session = 0;
    unsafe { ProcessIdToSessionId(pid, &mut session)? };
    Ok(session)
}

fn open_process(pid: u32) -> Result<Owned<HANDLE>> {
    unsafe {
        Ok(Owned::new(OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )?))
    }
}

fn image_path(process: HANDLE) -> Option<String> {
    fn query(process: HANDLE, buffer: &mut [u16]) -> Result<usize> {
        let mut length = buffer.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut length,
            )?;
        }
        Ok(length as usize)
    }

    let mut buffer = [0u16; 1024];
    match query(process, &mut buffer) {
        Ok(length) => Some(normalize_image_path(&String::from_utf16_lossy(
            &buffer[..length],
        ))),
        Err(error) if error.code() == ERROR_INSUFFICIENT_BUFFER.to_hresult() => {
            let mut buffer = vec![0u16; 32_768];
            let length = query(process, &mut buffer).ok()?;
            Some(normalize_image_path(&String::from_utf16_lossy(
                &buffer[..length],
            )))
        }
        Err(_) => None,
    }
}

fn app_user_model_id(process: HANDLE) -> Option<String> {
    let mut length = 0;
    let result = unsafe { GetApplicationUserModelId(process, &mut length, None) };
    if result != ERROR_INSUFFICIENT_BUFFER {
        return None;
    }
    let mut buffer = vec![0u16; length as usize];
    unsafe { GetApplicationUserModelId(process, &mut length, Some(PWSTR(buffer.as_mut_ptr()))) }
        .ok()
        .ok()?;
    Some(String::from_utf16_lossy(&buffer[..length.checked_sub(1)? as usize]).to_lowercase())
}
