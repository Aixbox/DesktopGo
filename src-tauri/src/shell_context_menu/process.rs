//! One disposable process per menu. Only paths, physical coordinates and the
//! selected verb cross the pipe; COM objects and menu messages stay in the child.
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdout, Command};
use tokio::time::timeout;
use windows::Win32::Foundation::{
    SetHandleInformation, HANDLE, HANDLE_FLAGS, HANDLE_FLAG_INHERIT, HWND,
};
use windows::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_PIPE};
use windows::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible,
};

const HELPER_ARG: &str = "--desktopgo-shell-menu";
const PREPARE_TIMEOUT: Duration = Duration::from_secs(6);
const PIPE_LIMIT: u64 = 256 * 1024;
type Response = Result<Option<String>, String>;
type Replies = Lines<BufReader<tokio::io::Take<ChildStdout>>>;

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Request {
    pub label: String,
    pub path: String,
    pub reveal_label: Option<String>,
    pub x: i32,
    pub y: i32,
    pub foreground: isize,
    pub source: isize,
}

#[derive(Debug, Serialize, Deserialize)]
enum Reply {
    Ready(isize),
    Invoking,
    Finished(Response),
}

fn send(reply: Reply) -> io::Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &reply)?;
    output.write_all(b"\n")?;
    output.flush()
}

pub(super) fn ready(hwnd: HWND) -> Result<(), String> {
    send(Reply::Ready(hwnd.0 as isize)).map_err(|e| e.to_string())
}

pub(super) fn invoking() -> Result<(), String> {
    send(Reply::Invoking).map_err(|e| e.to_string())
}

fn read_request() -> io::Result<Request> {
    // Don't wait on an interactive console, or leak our pipes to a launched app.
    for stream in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE] {
        unsafe {
            let handle = GetStdHandle(stream)?;
            if GetFileType(handle) != FILE_TYPE_PIPE {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0))?;
        }
    }
    Ok(serde_json::from_reader(
        io::stdin().lock().take(PIPE_LIMIT),
    )?)
}

pub(crate) fn run_helper() -> bool {
    if std::env::args_os().nth(1).as_deref() != Some(HELPER_ARG.as_ref()) {
        return false;
    }
    let request = read_request().map_err(|e| e.to_string());
    let _ = send(Reply::Finished(request.and_then(super::native::show)));
    true
}

// Assign before writing any request. On cancellation or parent exit, Windows
// kills this helper only, never an editor or other app launched by its menu.
fn bind_lifetime(child: &Child) -> io::Result<OwnedHandle> {
    let handle = child.raw_handle().ok_or(io::ErrorKind::BrokenPipe)?;
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
    unsafe {
        let job = OwnedHandle::from_raw_handle(CreateJobObjectW(None, None)?.0);
        let raw = HANDLE(job.as_raw_handle());
        SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        AssignProcessToJobObject(raw, HANDLE(handle))?;
        Ok(job)
    }
}

fn spawn(command: &mut Command) -> io::Result<(Child, OwnedHandle)> {
    let child = command
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let job = bind_lifetime(&child)?;
    Ok((child, job))
}

async fn read_reply(lines: &mut Replies) -> Result<Reply, String> {
    let line = lines
        .next_line()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Windows 菜单进程意外退出。")?;
    serde_json::from_str(&line).map_err(|_| "Windows 菜单进程返回了无效结果。".into())
}

async fn prepare(
    child: &mut Child,
    lines: &mut Replies,
    request: &Request,
) -> Result<Reply, String> {
    let data = serde_json::to_vec(request).map_err(|e| e.to_string())?;
    let mut input = child.stdin.take().ok_or("缺少菜单请求管道。")?;
    input.write_all(&data).await.map_err(|e| e.to_string())?;
    input.flush().await.map_err(|e| e.to_string())?;
    drop(input);
    read_reply(lines).await
}

async fn wait_for_choice(lines: &mut Replies, source: isize, menu: isize, pid: u32) -> Response {
    let mut invoking = false;
    loop {
        // Waiting for the user is not a slow extension. Probe the helper's own
        // message loop instead of imposing a deadline on a responsive popup.
        match timeout(Duration::from_secs(1), read_reply(lines)).await {
            Ok(Ok(Reply::Finished(result))) => return result,
            Ok(Ok(Reply::Invoking)) if !invoking => invoking = true,
            Ok(Ok(_)) => return Err("Windows 菜单进程状态异常。".into()),
            Ok(Err(error)) => return Err(error),
            Err(_) => unsafe {
                if !invoking && !IsWindowVisible(HWND(source as _)).as_bool() {
                    return Ok(None);
                }
                let hwnd = HWND(menu as _);
                let mut owner = 0;
                GetWindowThreadProcessId(hwnd, Some(&mut owner));
                if owner != pid || IsHungAppWindow(hwnd).as_bool() {
                    return Err("Windows 菜单扩展未响应。".into());
                }
            },
        }
    }
}

async fn exchange(
    child: &mut Child,
    lines: &mut Replies,
    request: &Request,
    limit: Duration,
) -> Response {
    let pid = child.id().ok_or("Windows 菜单进程已退出。")?;
    let first = timeout(limit, prepare(child, lines, request)).await;
    let result = match first {
        Ok(Ok(Reply::Ready(hwnd))) => wait_for_choice(lines, request.source, hwnd, pid).await,
        Ok(Ok(Reply::Finished(result))) => result,
        Ok(Ok(Reply::Invoking)) => Err("Windows 菜单进程状态异常。".into()),
        Ok(Err(error)) => Err(error),
        Err(_) => Err("加载 Windows 菜单扩展超时。".into()),
    };
    if result.is_err() || timeout(Duration::from_secs(1), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
    result
}

pub(super) async fn show(request: &Request) -> Response {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let (mut child, _job) = spawn(Command::new(exe).arg(HELPER_ARG))
        .map_err(|e| format!("无法启动独立的 Windows 菜单进程：{e}"))?;
    let pid = child.id().ok_or("Windows 菜单进程已退出。")?;
    let _ = unsafe { AllowSetForegroundWindow(pid) };
    let output = child.stdout.take().ok_or("缺少菜单响应管道。")?;
    let mut lines = BufReader::new(output.take(PIPE_LIMIT)).lines();
    exchange(&mut child, &mut lines, request, PREPARE_TIMEOUT).await
}

#[cfg(test)]
mod tests;
