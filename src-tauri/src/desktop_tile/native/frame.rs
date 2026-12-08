//! 桌面子窗口的整个矩形都是 WebView 客户区，包括拖动、切换焦点时的重绘。

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT};
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMNCRP_DISABLED, DWMNCRP_USEWINDOWSTYLE, DWMWA_NCRENDERING_POLICY,
};
use windows::Win32::UI::Controls::{
    SetWindowThemeAttribute, WTA_NONCLIENT, WTA_OPTIONS, WTNCA_NODRAWCAPTION, WTNCA_NODRAWICON,
    WTNCA_NOSYSMENU,
};
use windows::Win32::UI::WindowsAndMessaging::{
    HTCLIENT, PRF_NONCLIENT, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCHITTEST, WM_NCPAINT, WM_PRINT,
};

// UxTheme 用这两个非公开消息单独绘制经典标题和边框。
const WM_NCUAHDRAWCAPTION: u32 = 0x00ae;
const WM_NCUAHDRAWFRAME: u32 = 0x00af;

// 主题服务也可以直接触发默认窗口过程。为当前 HWND 关闭系统标题绘制，保留窗口名称。
pub(super) fn suppress_native_frame(hwnd: HWND, suppress: bool) {
    let policy = if suppress {
        DWMNCRP_DISABLED
    } else {
        DWMNCRP_USEWINDOWSTYLE
    };
    if let Err(error) = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_NCRENDERING_POLICY,
            &raw const policy as _,
            std::mem::size_of_val(&policy) as u32,
        )
    } {
        log::debug!("Desktop tile non-client composition policy unavailable: {error}");
    }
    let mask = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON | WTNCA_NOSYSMENU;
    let options = WTA_OPTIONS {
        dwMask: mask,
        dwFlags: if suppress { mask } else { 0 },
    };
    if let Err(error) = unsafe {
        SetWindowThemeAttribute(
            hwnd,
            WTA_NONCLIENT,
            &raw const options as _,
            std::mem::size_of_val(&options) as u32,
        )
    } {
        log::debug!("Desktop tile caption theme attribute unavailable: {error}");
    }
}

pub(super) fn dispatch(
    message: u32,
    lparam: LPARAM,
    forward: impl FnOnce(LPARAM) -> LRESULT,
) -> LRESULT {
    match message {
        WM_NCCALCSIZE | WM_NCPAINT | WM_NCUAHDRAWCAPTION | WM_NCUAHDRAWFRAME => LRESULT(0),
        WM_NCHITTEST => LRESULT(HTCLIENT as isize),
        // -1 让 DefWindowProc 跳过非客户区重绘，Tao 仍会收到激活和失焦通知。
        WM_NCACTIVATE => forward(LPARAM(-1)),
        WM_PRINT => forward(LPARAM(lparam.0 & !(PRF_NONCLIENT as isize))),
        _ => forward(lparam),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{
        PRF_CHILDREN, PRF_CLIENT, WM_MOUSEMOVE, WM_PAINT,
    };

    #[test]
    fn tile_drag_and_focus_never_request_a_caption_paint() {
        for msg in [
            WM_NCCALCSIZE,
            WM_NCPAINT,
            WM_NCUAHDRAWCAPTION,
            WM_NCUAHDRAWFRAME,
        ] {
            assert_eq!(
                dispatch(msg, LPARAM(1), |_| panic!("default frame drawing")),
                LRESULT(0)
            );
        }
        let forwarded = |param: LPARAM| LRESULT(param.0);
        assert_eq!(
            dispatch(WM_NCHITTEST, LPARAM(42), forwarded),
            LRESULT(HTCLIENT as isize)
        );
        assert_eq!(dispatch(WM_NCACTIVATE, LPARAM(0), forwarded), LRESULT(-1));
        let content = (PRF_CLIENT | PRF_CHILDREN) as isize;
        assert_eq!(
            dispatch(
                WM_PRINT,
                LPARAM(content | PRF_NONCLIENT as isize),
                forwarded
            ),
            LRESULT(content)
        );
        for msg in [WM_PAINT, WM_MOUSEMOVE] {
            assert_eq!(dispatch(msg, LPARAM(42), forwarded), LRESULT(42));
        }
    }
}
