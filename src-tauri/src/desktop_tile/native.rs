//! 管理桌面子窗口的 Win32 样式、父窗口、定位与拖动。

use std::cell::Cell;

use tauri::WebviewWindow;
use windows::Win32::Foundation::{
    GetLastError, SetLastError, COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WIN32_ERROR, WPARAM,
};
use windows::Win32::Graphics::Gdi::MapWindowPoints;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetDesktopWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
    IsIconic, SetLayeredWindowAttributes, SetParent, SetWindowLongW, SetWindowPos, GA_PARENT,
    GWL_EXSTYLE, GWL_STYLE, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, LWA_ALPHA, STYLESTRUCT,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
    SWP_NOZORDER, WINDOW_LONG_PTR_INDEX, WM_ERASEBKGND, WM_NCDESTROY, WM_STYLECHANGING, WS_CAPTION,
    WS_CHILD, WS_CLIPSIBLINGS, WS_EX_APPWINDOW, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME,
    WS_EX_LAYERED, WS_EX_STATICEDGE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_WINDOWEDGE,
    WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
};

use super::host::{self, DesktopHost};

mod drag;
mod frame;

const TILE_SUBCLASS: usize = 0x4454;

#[derive(Clone, Copy)]
struct Styles {
    window: u32,
    extended: u32,
}

impl Styles {
    fn read(hwnd: HWND) -> Self {
        Self {
            window: unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32,
            extended: unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32,
        }
    }

    fn write(self, hwnd: HWND) -> Result<(), String> {
        write_style(hwnd, GWL_STYLE, self.window)?;
        write_style(hwnd, GWL_EXSTYLE, self.extended)
    }
}

#[derive(Clone, Copy)]
struct Attachment {
    hwnd: HWND,
    host: DesktopHost,
    original: Styles,
}

// 这些状态只在拥有窗口的线程读写，避免持锁调用会同步派发消息的 Win32 API。
thread_local! {
    static ATTACHMENT: Cell<Option<Attachment>> = const { Cell::new(None) };
}

fn tile_window_style(style: u32) -> u32 {
    // Tao 仍按顶层窗口生成样式，即使 decorations(false) 也会写入 WS_CAPTION。
    // 挂载和 WM_STYLECHANGING 共用此处的掩码。WS_CAPTION 包含 WS_BORDER 和 WS_DLGFRAME。
    let frame = WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0;
    (style | WS_CHILD.0 | WS_CLIPSIBLINGS.0) & !(WS_POPUP.0 | frame)
}

fn tile_extended_style(style: u32, layered_children: bool) -> u32 {
    let edges =
        WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0 | WS_EX_STATICEDGE.0 | WS_EX_DLGMODALFRAME.0;
    let style = (style | WS_EX_TOOLWINDOW.0) & !(WS_EX_APPWINDOW.0 | WS_EX_TOPMOST.0 | edges);
    if layered_children {
        style | WS_EX_LAYERED.0
    } else {
        style
    }
}

fn write_style(hwnd: HWND, index: WINDOW_LONG_PTR_INDEX, style: u32) -> Result<(), String> {
    unsafe {
        SetLastError(WIN32_ERROR(0));
        let previous = SetWindowLongW(hwnd, index, style as i32);
        let error = GetLastError().0;
        if previous == 0 && error != 0 {
            return Err(format!(
                "SetWindowLongW({}) failed: Win32 error {error}",
                index.0
            ));
        }
    }
    Ok(())
}

fn actual_parent(hwnd: HWND) -> HWND {
    unsafe { GetAncestor(hwnd, GA_PARENT) }
}

fn change_parent(hwnd: HWND, parent: Option<HWND>) -> Result<(), String> {
    let expected = parent.unwrap_or_else(|| unsafe { GetDesktopWindow() });
    if actual_parent(hwnd) == expected {
        return Ok(());
    }
    let result = unsafe { SetParent(hwnd, parent) };
    confirm_parent(expected, actual_parent(hwnd), result)
}

fn confirm_parent(
    expected: HWND,
    actual: HWND,
    result: windows::core::Result<HWND>,
) -> Result<(), String> {
    // SetParent 返回旧父窗口。旧关系可能为空，同步消息也可能留下无关的 last-error。
    // 最终关系比返回的旧句柄或 last-error 更能说明是否挂载成功。
    if actual == expected {
        return Ok(());
    }
    match result {
        Err(error) => Err(format!(
            "SetParent to desktop host {:p} failed: {error}",
            expected.0
        )),
        Ok(_) => Err(format!(
            "SetParent did not attach to desktop host {:p}",
            expected.0
        )),
    }
}

fn bounds(hwnd: HWND) -> Result<RECT, String> {
    let mut result = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut result) }
        .map_err(|error| format!("Failed to read desktop tile bounds: {error}"))?;
    Ok(result)
}

fn origin(bounds: RECT) -> POINT {
    POINT {
        x: bounds.left,
        y: bounds.top,
    }
}

fn client_position(host: HWND, screen: POINT) -> Result<POINT, String> {
    let mut points = [screen];
    unsafe {
        SetLastError(WIN32_ERROR(0));
        let offset = MapWindowPoints(None, Some(host), &mut points);
        let error = GetLastError().0;
        if offset == 0 && error != 0 {
            return Err(format!(
                "Failed to map desktop coordinates: Win32 error {error}"
            ));
        }
    }
    Ok(points[0])
}

fn enter_tile(attachment: Attachment, position: POINT) -> Result<(), String> {
    let Attachment { hwnd, host, .. } = attachment;
    let styles = Styles::read(hwnd);
    let installed = unsafe {
        SetWindowSubclass(
            hwnd,
            Some(tile_subclass),
            TILE_SUBCLASS,
            host.layered_children as usize,
        )
    };
    if !installed.as_bool() {
        return Err("Failed to install desktop tile window handler".into());
    }
    frame::suppress_native_frame(hwnd, true);
    if styles.extended & WS_EX_TOPMOST.0 != 0 {
        unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
        }
        .map_err(|error| format!("Failed to leave the topmost window layer: {error}"))?;
    }
    // Win32 要求先清除 WS_POPUP 并设置 WS_CHILD，再从桌面改挂到新的父窗口。
    Styles {
        window: tile_window_style(styles.window),
        extended: tile_extended_style(styles.extended, host.layered_children),
    }
    .write(hwnd)?;
    change_parent(hwnd, Some(host.window))?;
    let point = client_position(host.window, position)?;
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOP),
            point.x,
            point.y,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOCOPYBITS | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOSIZE,
        )
    }
    .map_err(|error| format!("Failed to place the tile above the desktop icons: {error}"))?;
    // 在 Explorer 中就位后才显示新分层表面，跳过顶层窗口的中间合成帧。
    if host.layered_children {
        unsafe { SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA) }
            .map_err(|error| format!("Failed to prepare desktop composition: {error}"))?;
    }
    Ok(())
}

fn leave_tile(attachment: Attachment, position: POINT) -> Result<(), String> {
    let Attachment {
        hwnd, mut original, ..
    } = attachment;
    drag::stop(hwnd);
    unsafe {
        let _ = RemoveWindowSubclass(hwnd, Some(tile_subclass), TILE_SUBCLASS);
    }
    change_parent(hwnd, None)?;
    frame::suppress_native_frame(hwnd, false);
    // 启动时窗口先隐藏，恢复模式时保留用户眼前的可见状态。
    original.window =
        (original.window & !WS_VISIBLE.0) | (Styles::read(hwnd).window & WS_VISIBLE.0);
    original.write(hwnd)?;
    let order = if original.extended & WS_EX_TOPMOST.0 != 0 {
        HWND_TOPMOST
    } else {
        HWND_TOP
    };
    unsafe {
        SetWindowPos(
            hwnd,
            Some(order),
            position.x,
            position.y,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOSIZE,
        )
    }
    .map_err(|error| format!("Failed to restore regular window placement: {error}"))
}

fn attach(window: &WebviewWindow, hwnd: HWND) -> Result<(), String> {
    let host = host::find()?;
    if unsafe { IsIconic(hwnd) }.as_bool() {
        window
            .unminimize()
            .map_err(|error| format!("Failed to restore the minimized window: {error}"))?;
    }
    let position = origin(bounds(hwnd)?);
    let attachment = Attachment {
        hwnd,
        host,
        original: Styles::read(hwnd),
    };
    if let Err(error) = enter_tile(attachment, position) {
        return Err(rollback_error(error, leave_tile(attachment, position)));
    }
    ATTACHMENT.set(Some(attachment));
    log::info!(
        "Desktop tile attached: hwnd={:p}, host={:p}, layered={}",
        hwnd.0,
        host.window.0,
        host.layered_children
    );
    Ok(())
}

fn rollback_error(error: String, rollback: Result<(), String>) -> String {
    match rollback {
        Ok(()) => error,
        Err(rollback) => format!("{error}; window rollback failed: {rollback}"),
    }
}

fn window_handle(window: &WebviewWindow) -> Result<HWND, String> {
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("Failed to resolve desktop tile HWND: {error}"))?;
    if unsafe { GetWindowThreadProcessId(hwnd, None) } != unsafe { GetCurrentThreadId() } {
        return Err("Desktop tile operation must execute on the window thread".into());
    }
    Ok(hwnd)
}

pub(super) fn set_enabled(window: &WebviewWindow, enabled: bool) -> Result<(), String> {
    let hwnd = window_handle(window)?;
    if enabled {
        return attach(window, hwnd);
    }
    let attachment = attached_window(hwnd)?;
    let position = origin(bounds(hwnd)?);
    if let Err(error) = leave_tile(attachment, position) {
        return Err(rollback_error(error, enter_tile(attachment, position)));
    }
    ATTACHMENT.set(None);
    log::info!("Desktop tile detached: hwnd={:p}", hwnd.0);
    Ok(())
}

fn attached_window(hwnd: HWND) -> Result<Attachment, String> {
    ATTACHMENT
        .get()
        .filter(|attachment| {
            attachment.hwnd == hwnd && actual_parent(hwnd) == attachment.host.window
        })
        .ok_or_else(|| "Window is not attached to the Explorer desktop".into())
}

fn move_tile(attachment: Attachment, screen: POINT) -> Result<(), String> {
    let point = client_position(attachment.host.window, screen)?;
    unsafe {
        SetWindowPos(
            attachment.hwnd,
            None,
            point.x,
            point.y,
            0,
            0,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSIZE,
        )
    }
    .map_err(|error| format!("Failed to move desktop tile: {error}"))
}

pub(super) fn set_position(window: &WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    move_tile(attached_window(window_handle(window)?)?, POINT { x, y })
}

pub(super) fn center(window: &WebviewWindow) -> Result<(), String> {
    let hwnd = window_handle(window)?;
    let attachment = attached_window(hwnd)?;
    let layout = crate::window_geometry::resolve_display_layout(window)
        .ok_or_else(|| "Failed to resolve desktop tile monitor".to_string())?;
    let rect = bounds(hwnd)?;
    let (x, y) = crate::window_geometry::center_position_in_layout(
        &layout,
        (rect.right - rect.left) as u32,
        (rect.bottom - rect.top) as u32,
    );
    move_tile(attachment, POINT { x, y })
}

pub(super) fn start_dragging(window: &WebviewWindow) -> Result<(), String> {
    drag::start(attached_window(window_handle(window)?)?)
}

unsafe extern "system" fn tile_subclass(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    layered: usize,
) -> LRESULT {
    match message {
        WM_STYLECHANGING if lparam.0 != 0 => {
            // Tao 会根据自有状态重算原生样式，例如首次显示、DPI 或窗口尺寸变化时。
            let styles = &mut *(lparam.0 as *mut STYLESTRUCT);
            let index = wparam.0 as i32;
            if index == GWL_STYLE.0 {
                styles.styleNew = tile_window_style(styles.styleNew);
            } else if index == GWL_EXSTYLE.0 {
                styles.styleNew = tile_extended_style(styles.styleNew, layered != 0);
            }
        }
        // Tao 会把透明背景的 RGB(0,0,0) 当作实色填满客户区。WebView2 自己绘制
        // 内容，跳过父窗口这次擦除，避免重挂载或移动过程中露出黑底。
        WM_ERASEBKGND => return LRESULT(1),
        WM_NCDESTROY => {
            drag::stop(hwnd);
            if ATTACHMENT
                .get()
                .is_some_and(|attachment| attachment.hwnd == hwnd)
            {
                ATTACHMENT.set(None);
            }
            let _ = RemoveWindowSubclass(hwnd, Some(tile_subclass), id);
        }
        _ if drag::handle_message(hwnd, message, wparam) => return LRESULT(0),
        _ => {}
    }
    frame::dispatch(message, lparam, |param| {
        DefSubclassProc(hwnd, message, wparam, param)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn successful_reparent_is_not_rejected_because_a_callback_left_error_87() {
        let host = HWND(1usize as _);
        let stale_error =
            windows::core::Error::from_hresult(windows::core::HRESULT(0x80070057u32 as i32));
        assert!(confirm_parent(host, host, Err(stale_error)).is_ok());
        assert!(confirm_parent(host, HWND::default(), Ok(HWND::default())).is_err());
    }

    #[test]
    fn tao_style_refresh_keeps_tile_a_visible_child() {
        let window = tile_window_style(WS_POPUP.0 | WS_VISIBLE.0 | WS_MINIMIZEBOX.0);
        assert_eq!(window, WS_CHILD.0 | WS_VISIBLE.0 | WS_CLIPSIBLINGS.0);
        let restored = tile_extended_style(WS_EX_APPWINDOW.0 | WS_EX_TOPMOST.0, true);
        assert_eq!(restored, WS_EX_TOOLWINDOW.0 | WS_EX_LAYERED.0);
        assert_eq!(tile_extended_style(0, false), WS_EX_TOOLWINDOW.0);
    }

    #[test]
    fn refreshed_tile_has_no_native_frame_at_any_tested_dpi() {
        use windows::Win32::UI::HiDpi::AdjustWindowRectExForDpi;
        use windows::Win32::UI::WindowsAndMessaging::{
            WINDOW_EX_STYLE, WINDOW_STYLE, WS_CLIPCHILDREN, WS_EX_ACCEPTFILES,
        };

        // Tao 的顶层窗口即使 decorations(false) 也会带标题栏、系统菜单和凸边。
        let decorations = WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0;
        let edges =
            WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0 | WS_EX_STATICEDGE.0 | WS_EX_DLGMODALFRAME.0;
        let client = RECT {
            left: 0,
            top: 0,
            right: 800,
            bottom: 600,
        };
        for visibility in [0, WS_VISIBLE.0] {
            let window = tile_window_style(WS_CLIPCHILDREN.0 | visibility | decorations);
            assert_eq!(
                window,
                WS_CHILD.0 | WS_CLIPSIBLINGS.0 | WS_CLIPCHILDREN.0 | visibility
            );
            for layered in [false, true] {
                let extended = tile_extended_style(WS_EX_ACCEPTFILES.0 | edges, layered);
                let expected = WS_EX_TOOLWINDOW.0 | WS_EX_ACCEPTFILES.0;
                assert_eq!(
                    extended,
                    if layered {
                        expected | WS_EX_LAYERED.0
                    } else {
                        expected
                    }
                );
                for dpi in [96, 144, 192] {
                    let mut outer = client;
                    unsafe {
                        AdjustWindowRectExForDpi(
                            &mut outer,
                            WINDOW_STYLE(window),
                            false,
                            WINDOW_EX_STYLE(extended),
                            dpi,
                        )
                    }
                    .unwrap();
                    assert_eq!(outer, client, "native frame at {dpi} DPI");
                }
            }
        }
    }
}
