use std::{os::windows::io::AsRawHandle, path::Path};
use tokio::net::windows::named_pipe::NamedPipeServer;
use windows::core::Owned;
use windows::Win32::Foundation::{FILETIME, HANDLE};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

#[link(name = "kernel32")]
extern "system" {
    fn GetNamedPipeClientProcessId(pipe: *mut std::ffi::c_void, pid: *mut u32) -> i32;
}
fn started(process: HANDLE) -> Option<u64> {
    let mut created = FILETIME::default();
    unsafe {
        GetProcessTimes(
            process,
            &mut created,
            &mut FILETIME::default(),
            &mut FILETIME::default(),
            &mut FILETIME::default(),
        )
        .ok()?
    };
    Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}
// The caller is the launching process instance, not a self-asserted JSON field.
pub(super) fn caller(pipe: &NamedPipeServer, executable: &Path) -> Option<String> {
    let mut pid = 0;
    unsafe {
        if GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) == 0 {
            return None;
        }
        let client = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let mut path = vec![0u16; 32768];
        let mut size = path.len() as u32;
        QueryFullProcessImageNameW(
            *client,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(path.as_mut_ptr()),
            &mut size,
        )
        .ok()?;
        let actual = String::from_utf16(&path[..size as usize]).ok()?;
        if std::fs::canonicalize(actual).ok()? != executable.canonicalize().ok()?
            || !matches!(std::fs::read(executable), Ok(bytes) if bytes == include_bytes!(concat!(env!("OUT_DIR"), "/desktopgo-cli.exe")).as_slice())
        {
            return None;
        }
        let snapshot = Owned::new(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?);
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        Process32FirstW(*snapshot, &mut entry).ok()?;
        while entry.th32ProcessID != pid {
            Process32NextW(*snapshot, &mut entry).ok()?;
        }
        let parent = entry.th32ParentProcessID;
        let process =
            Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, parent).ok()?);
        let born = started(*process)?;
        (born <= started(*client)?).then(|| format!("cli:{parent}:{born}"))
    }
}
